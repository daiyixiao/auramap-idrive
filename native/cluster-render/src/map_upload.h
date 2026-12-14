/* SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (C) 2026 Robert Nisipeanu */
#ifndef CRS_MAP_UPLOAD_H
#define CRS_MAP_UPLOAD_H

#include "dirty_tiles.h"

namespace crs {

/* Split only the exact planner's writes. Hidden tiles and the noise
 * filter's decisions belong to that planner. */
void trim_map(crk::UploadPlan *plan, const uint8_t *shown, const uint8_t *frame, uint32_t w, uint32_t h);

class MapUpload {
public:
    using Bytes = std::vector<uint8_t>;
    /* An indexed bank has the same physical size and sampling as a direct
     * bank. The first by/4 rows address the following rows in 8-byte units.
     * Supports any w % 8 == 0, h % 16 == 0 where dictionary slots < 65536
     * (both stock 1088x480 and fullscreen 1632x608). */
    static constexpr size_t kTable = 65536;
    static constexpr size_t kRow = 544 * 4;
    static constexpr size_t kIndices = 30 * kRow;
    static constexpr size_t kBytes = 120 * kRow;

    void configure(uint32_t w, uint32_t h);
    crk::UploadPlan plan(Bytes &blocks, unsigned bank, bool index);
    void commit(unsigned bank, bool ok);
    bool indexed(unsigned bank) const { return banks_[bank].indexed; }
    void reset();
    const Bytes &pixels(unsigned bank) const { return banks_[bank].bytes; }
    size_t row_bytes() const { return row_bytes_; }
    size_t max_bytes() const { return total_bytes_; }

private:
    struct Bank {
        Bytes bytes;
        bool indexed = false;
    };
    uint32_t bx_ = 272;
    uint32_t by_ = 120;
    size_t row_bytes_ = kRow;
    size_t idx_bytes_ = kIndices;
    size_t total_bytes_ = kBytes;
    Bank banks_[2];
    Bytes dictionary_;
    std::vector<uint16_t> lookup_;
    size_t encode(const Bytes &blocks, size_t limit);
};

}  // namespace crs
#endif
