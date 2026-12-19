/* SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (C) 2026 Robert Nisipeanu */
#include "service.h"

#include <fcntl.h>
#include <time.h>
#include <unistd.h>

#include <algorithm>
#include <cstdio>
#include <cstring>

#include "log.h"

namespace crs {

Service::Service(Gpu *gpu, Port *port, const ServiceConfig &cfg) : cfg_(cfg), slots_(port, nullptr)
{
    for (const TargetSpec &t : cfg_.targets)
        slots_.add(t);
    comp_.reset(new Compositor(gpu, &slots_, cfg_.budget, cfg_.upload_burst_ms, cfg_.limits));
    comp_->set_slow_flush_ms(cfg_.slow_flush_ms);
    comp_->set_file_tick_ms(1000 / std::max(1, cfg_.fps));
    comp_->set_fade_ms(cfg_.fade_ms);
    slots_.set_scenes(comp_.get());
    Governor *gov = &comp_->governor();
    slots_.on_evidence = [gov](Evidence e, const std::string &detail, int64_t now_ms) {
        gov->evidence(e, now_ms, detail);
    };
    server_.reset(new Server(comp_.get(), &slots_, cfg_.backend));
    server_->set_scene_files(cfg_.scene_files);
    server_->set_drop_ins(cfg_.drop_ins);
}

bool Service::start(std::string *err)
{
    return comp_->init(err) && server_->listen(cfg_.socket_path, cfg_.socket_mode, cfg_.socket_group, err);
}

size_t Service::poll_fds(std::vector<pollfd> *fds) const
{
    const size_t first = fds->size();
    server_->poll_fds(fds);
    return first;
}

int Service::timeout_ms(int64_t now_ms) const
{
    bool active = false;
    for (size_t i = 0; i < slots_.targets().size(); i++)
        active = active || slots_.requested((int)i);
    /* Idle: four times a second, so a stalled layer's state, a slot poll and
     * the status file stay current. */
    int64_t t = active ? 1000 / std::max(1, cfg_.fps) : 250;
    for (int64_t w : {comp_->wake_in_ms(now_ms), slots_.wake_in_ms(now_ms)})
        if (w > 0 && w < t)
            t = w;
    return (int)t;
}

void Service::after_poll(const std::vector<pollfd> &fds, size_t first, int64_t now_ms)
{
    server_->handle(fds, first, now_ms);
    comp_->arrange(now_ms);
    slots_.follow(now_ms);
    slots_.tick(now_ms);
    comp_->render(now_ms);
    server_->report(now_ms);
    if (now_ms - probe_ms_ >= 1000) {
        probe_ms_ = now_ms;
        check_link_slow(now_ms);
    }
    if (now_ms - minute_ms_ >= kMinuteMs) {
        minute_ms_ = now_ms;
        log_minute(now_ms);
    }
    if (!cfg_.status_path.empty() && now_ms - status_ms_ >= 1000) {
        status_ms_ = now_ms;
        const std::string tmp = cfg_.status_path + ".tmp";
        const std::string text = server_->status_text(now_ms);
        int fd = open(tmp.c_str(), O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0644);
        if (fd >= 0) {
            const bool whole = write(fd, text.data(), text.size()) == (ssize_t)text.size();
            close(fd);
            if (whole)
                rename(tmp.c_str(), cfg_.status_path.c_str());
            else
                unlink(tmp.c_str());
        }
        if (comp_->stage_times().tick(now_ms, StageTimes::thread_cpu_ns(), (int64_t)time(nullptr)))
            write_beside("stages.txt", comp_->stage_times().text());
    }
}

bool Service::write_beside(const char *name, const std::string &text)
{
    const size_t slash = cfg_.status_path.rfind('/');
    if (slash == std::string::npos)
        return false;
    const std::string path = cfg_.status_path.substr(0, slash + 1) + name, tmp = path + ".tmp";
    int fd = open(tmp.c_str(), O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0644);
    if (fd < 0)
        return false;
    const bool whole = write(fd, text.data(), text.size()) == (ssize_t)text.size();
    close(fd);
    if (whole && rename(tmp.c_str(), path.c_str()) == 0)
        return true;
    unlink(tmp.c_str());
    return false;
}

void Service::check_link_slow(int64_t now_ms)
{
    uint64_t total_bytes = 0;
    bool any_shown = false;
    for (size_t i = 0; i < slots_.targets().size(); i++) {
        if (slots_.status((int)i).state == TargetState::Shown) {
            any_shown = true;
            total_bytes += comp_->write_stats((int)i).bytes;
        }
    }
    const bool uploading = any_shown && total_bytes > probe_bytes_;
    probe_bytes_ = total_bytes;
    if (!uploading)
        return;

    /* Probe /proc/net/tcp & tcp6 for established non-loopback sockets with
     * active retransmission timeouts or large queued retransmits (upstream #398/#400). */
    for (const char *path : {"/proc/net/tcp", "/proc/net/tcp6"}) {
        FILE *fp = std::fopen(path, "r");
        if (!fp)
            continue;
        char line[512];
        if (!std::fgets(line, sizeof line, fp)) {
            std::fclose(fp);
            continue;
        }
        while (std::fgets(line, sizeof line, fp)) {
            unsigned sl = 0, st = 0, tr = 0, retr = 0;
            unsigned long long tx_q = 0, rx_q = 0, tm_when = 0;
            char rem[80] = "";
            if (std::sscanf(line, " %u: %*[^ ] %79[^ ] %x %llx:%llx %x:%llx %x",
                            &sl, rem, &st, &tx_q, &rx_q, &tr, &tm_when, &retr) != 8)
                continue;
            if (st != 1) /* TCP_ESTABLISHED */
                continue;
            if (std::strncmp(rem, "0100007F:", 9) == 0 ||
                std::strncmp(rem, "00000000000000000000000001000000:", 33) == 0)
                continue;
            /* Ignore external HTTPS/Tailscale traffic (port 443 = 0x01BB).
             * Only local cluster/display links count as display-link congestion. */
            const char *colon = std::strrchr(rem, ':');
            if (!colon || std::strcmp(colon + 1, "01BB") == 0)
                continue;
            /* Skip non-private IPv4 remotes (e.g. Tailscale DERP / cloud). */
            if (std::strlen(rem) == 13 && colon == rem + 8) {
                unsigned b0 = 0, b1 = 0, b2 = 0, b3 = 0;
                if (std::sscanf(rem, "%2x%2x%2x%2x:", &b3, &b2, &b1, &b0) == 4) {
                    const bool priv = (b0 == 10) || (b0 == 169 && b1 == 254) ||
                                      (b0 == 192 && b1 == 168) || (b0 == 172 && b1 >= 16 && b1 <= 31);
                    if (!priv)
                        continue;
                }
            }
            if (retr > 0 || ((tr == 1 || tr == 4) && tx_q >= 65536ULL)) {
                char detail[96];
                std::snprintf(detail, sizeof detail, "tcp %s q=%lluKB tr=%u rto=%u",
                              rem, (unsigned long long)(tx_q / 1024), tr, retr);
                comp_->governor().evidence(Evidence::LinkSlow, now_ms, detail);
                std::fclose(fp);
                return;
            }
        }
        std::fclose(fp);
    }
}

void Service::log_minute(int64_t now_ms)
{
    stats_.resize(slots_.targets().size());
    stats_ms_.resize(slots_.targets().size(), now_ms);
    for (size_t i = 0; i < slots_.targets().size(); i++) {
        if (slots_.status((int)i).state != TargetState::Shown)
            continue;
        const WriteStats w = comp_->write_stats((int)i), &last = stats_[i];
        /* A layer gone since takes its counts with it. */
        auto since = [](uint64_t now, uint64_t then) { return now >= then ? now - then : now; };
        const std::string rendering = slots_.rendering_text((int)i, now_ms);
        const uint64_t frames = since(w.frames, last.frames);
        log_info("target %s: in the last %lld s its layers wrote %llu frames (%llu ms from offer to flush on average), "
                 "%llu KB, %llu failed, %llu budget holds; %s",
                 slots_.targets()[i].name.c_str(), (long long)((now_ms - stats_ms_[i]) / 1000),
                 (unsigned long long)frames,
                 (unsigned long long)(frames ? since(w.age_ms, last.age_ms) / frames : 0),
                 (unsigned long long)(since(w.bytes, last.bytes) / 1024),
                 (unsigned long long)since(w.failed, last.failed), (unsigned long long)since(w.holds, last.holds),
                 rendering.c_str());
        stats_[i] = w;
        stats_ms_[i] = now_ms;
    }
}

void Service::shutdown(int64_t now_ms)
{
    for (size_t i = 0; i < slots_.targets().size(); i++)
        slots_.want((int)i, false, false);
    /* Lingering targets are released at once: past every linger. */
    slots_.tick(now_ms);
    slots_.tick(now_ms + 3600 * 1000);
    slots_.unpublish_all();
}

}  // namespace crs
