#include "tiff_ifd.hpp"

#include <cstring>
#include <algorithm>
#include <cmath>

#include "image_io.hpp"

namespace spkhost {

const uint8_t* TiffBytes::view(size_t at, size_t length) const {
    if (!in_range(at, length)) return nullptr;
    if (d_) return d_ + at;
    if (at >= window_start_ && at - window_start_ < window_.size() &&
        length <= window_.size() - (at - window_start_)) return window_.data() + (at - window_start_);
    if (!file_) return nullptr;
    // Nearby IFD scalars share a small read. Pixel strips are requested only by the decoder.
    window_.resize(std::min(n_ - at, std::max(length, size_t(4096))));
    window_start_ = at;
    file_->seekg(static_cast<std::streamoff>(at));
    if (!file_->read(reinterpret_cast<char*>(window_.data()), static_cast<std::streamsize>(window_.size()))) {
        window_.clear();
        return nullptr;
    }
    return window_.data();
}

bool TiffBytes::header(uint32_t& first_ifd) {
    const uint8_t* prefix = view(0, 8);
    if (!prefix) return false;
    if (prefix[0] == 'I' && prefix[1] == 'I') little_ = true;
    else if (prefix[0] == 'M' && prefix[1] == 'M') little_ = false;
    else return false;
    if (u16(2) != 42) return false;
    first_ifd = u32(4);
    return true;
}

uint16_t TiffBytes::u16(size_t at) const {
    const auto* p = view(at, 2);
    if (!p) return 0;
    return little_ ? uint16_t(p[0] | (p[1] << 8)) : uint16_t((p[0] << 8) | p[1]);
}

uint32_t TiffBytes::u32(size_t at) const {
    const auto* p = view(at, 4);
    if (!p) return 0;
    const uint32_t a = p[0], b = p[1], c = p[2], e = p[3];
    return little_ ? (a | (b << 8) | (c << 16) | (e << 24)) : ((a << 24) | (b << 16) | (c << 8) | e);
}

size_t TiffBytes::type_size(uint16_t type) {
    switch (type) {
        case 1: case 2: case 6: case 7: return 1;
        case 3: case 8: return 2;
        case 4: case 9: case 11: case 13: return 4;
        case 5: case 10: case 12: return 8;
        default: return 0;
    }
}

bool TiffBytes::read_ifd(uint32_t at, Ifd& out, uint32_t* next) const {
    out.clear();
    if (!view(at, 2)) return false;
    const uint16_t count = u16(at);
    const size_t start = size_t(at) + 2;
    if (!view(start, size_t(count) * 12 + 4)) return false;
    for (uint16_t i = 0; i < count; ++i) {
        const size_t e = start + size_t(i) * 12;
        Entry entry;
        const uint16_t tag = u16(e);
        entry.type = u16(e + 2);
        entry.count = u32(e + 4);
        const size_t unit = type_size(entry.type);
        if (!unit) continue;
        const uint64_t total = uint64_t(unit) * entry.count;
        if (total <= 4) entry.value_at = e + 8;
        else {
            entry.value_at = u32(e + 8);
            if (!in_range(entry.value_at, size_t(total))) continue;
        }
        out[tag] = entry;
    }
    if (next) *next = u32(start + size_t(count) * 12);
    return true;
}

bool TiffBytes::numbers(const Ifd& ifd, uint16_t tag, std::vector<double>& out, uint32_t limit) const {
    out.clear();
    auto it = ifd.find(tag);
    if (it == ifd.end()) return false;
    const Entry& e = it->second;
    const size_t unit = type_size(e.type);
    const uint32_t count = std::min(e.count, limit);
    const auto* values = view(e.value_at, size_t(count) * unit);
    if (!values) return false;
    out.reserve(count);
    for (uint32_t i = 0; i < count; ++i) {
        const size_t at = e.value_at + size_t(i) * unit;
        switch (e.type) {
            case 1: case 7: out.push_back(values[i]); break;
            case 6: out.push_back(int8_t(values[i])); break;
            case 3: out.push_back(u16(at)); break;
            case 8: out.push_back(int16_t(u16(at))); break;
            case 4: case 13: out.push_back(u32(at)); break;
            case 9: out.push_back(int32_t(u32(at))); break;
            case 5: {
                const uint32_t num = u32(at), den = u32(at + 4);
                out.push_back(den ? double(num) / den : 0.0);
                break;
            }
            case 10: {
                const int32_t num = int32_t(u32(at)), den = int32_t(u32(at + 4));
                out.push_back(den ? double(num) / den : 0.0);
                break;
            }
            case 11: { uint32_t bits = u32(at); float f; std::memcpy(&f, &bits, 4); out.push_back(f); break; }
            case 12: {
                uint64_t lo = u32(at), hi = u32(at + 4);
                uint64_t bits = little_ ? (lo | (hi << 32)) : ((lo << 32) | hi);
                double v; std::memcpy(&v, &bits, 8); out.push_back(v);
                break;
            }
            default: return false;
        }
    }
    return !out.empty();
}

bool TiffBytes::number(const Ifd& ifd, uint16_t tag, double& out) const {
    std::vector<double> v;
    if (!numbers(ifd, tag, v, 1)) return false;
    out = v[0];
    return true;
}

bool TiffBytes::text(const Ifd& ifd, uint16_t tag, std::string& out) const {
    auto it = ifd.find(tag);
    if (it == ifd.end() || (it->second.type != 2 && it->second.type != 7)) return false;
    const char* s = reinterpret_cast<const char*>(view(it->second.value_at, it->second.count));
    if (!s) return false;
    size_t len = 0;
    while (len < it->second.count && s[len]) ++len;
    out.assign(s, len);
    while (!out.empty() && (out.back() == ' ')) out.pop_back();
    return !out.empty();
}

bool TiffBytes::bytes(const Ifd& ifd, uint16_t tag, std::vector<uint8_t>& out) const {
    auto it = ifd.find(tag);
    if (it == ifd.end()) return false;
    const size_t len = type_size(it->second.type) * it->second.count;
    const auto* value = view(it->second.value_at, len);
    if (!value) return false;
    out.assign(value, value + len);
    return true;
}

void capture_exif_value(Metadata& meta, uint16_t tag, uint16_t type, uint32_t count,
                        bool little, const uint8_t* data, size_t bytes) {
    const size_t unit = TiffBytes::type_size(type);
    if (!portable_exif_tag(tag) || !unit || type == 13 || !count || uint64_t(unit) * count != bytes || bytes > 16384 || !data) return;
    size_t retained = 0; for (const auto& item : meta.extra_exif) retained += item.second.bytes.size();
    // Reserve room for IFD entries and canonical fields inside JPEG's APP1.
    // A duplicate callback replaces its old value without consuming budget twice.
    if (const auto old = meta.extra_exif.find(tag); old != meta.extra_exif.end()) retained -= old->second.bytes.size();
    if (retained > 32768 - bytes) return;
    ExifValue value{type, count, std::vector<uint8_t>(data, data + bytes)};
    const size_t endian_unit = (type == 5 || type == 10) ? 4 : unit;
    if (!little && endian_unit > 1)
        for (size_t at = 0; at < bytes; at += endian_unit)
            std::reverse(value.bytes.begin() + at, value.bytes.begin() + at + endian_unit);
    auto u16 = [&](size_t at) { return uint16_t(value.bytes[at]) | (uint16_t(value.bytes[at + 1]) << 8); };
    auto u32 = [&](size_t at) { return uint32_t(u16(at)) | (uint32_t(u16(at + 2)) << 16); };
    if (count == 1 && type == 3) {
        const double number = u16(0);
        if (tag == 0x8822 && number > 0) meta.exposure_program = number;
        if (tag == 0xA405 && number > 0) meta.focal_35mm = number;
    }
    if (tag == 0x9204 && count == 1 && type == 10) {
        const int32_t numerator = int32_t(u32(0)), denominator = int32_t(u32(4));
        if (denominator) meta.exposure_bias_ev = double(numerator) / denominator;
    }
    meta.extra_exif[tag] = std::move(value);
}

void read_exif_metadata(TiffBytes& tiff, uint32_t ifd0, Metadata& meta) {
    TiffBytes::Ifd root;
    if (!tiff.read_ifd(ifd0, root)) return;
    read_exif_metadata(tiff, root, meta);
}

void read_exif_metadata(TiffBytes& tiff, const TiffBytes::Ifd& root, Metadata& meta) {
    std::string s;
    double v;
    if (tiff.text(root, 0x010F, s)) meta.make = s;
    if (tiff.text(root, 0x0110, s)) meta.model = s;
    if (tiff.number(root, 0x0112, v) && v >= 1 && v <= 8) meta.orientation = int(v);
    if (tiff.text(root, 0x0132, s) && meta.datetime_original.empty()) meta.datetime_original = s;
    double exif_at = 0;
    if (!tiff.number(root, 0x8769, exif_at)) return;
    TiffBytes::Ifd exif;
    if (!tiff.read_ifd(uint32_t(exif_at), exif)) return;
    for (const auto& [tag, entry] : exif) {
        const uint64_t bytes = uint64_t(TiffBytes::type_size(entry.type)) * entry.count;
        if (portable_exif_tag(tag) && bytes <= 16384)
            capture_exif_value(meta, tag, entry.type, entry.count, tiff.little(), tiff.view(entry.value_at, size_t(bytes)), size_t(bytes));
    }
    if (tiff.number(exif, 0x829A, v) && v > 0) meta.shutter_s = v;
    if (tiff.number(exif, 0x829D, v) && v > 0) meta.aperture = v;
    if (tiff.number(exif, 0x8827, v) && v > 0) meta.iso = v;
    if (tiff.number(exif, 0x920A, v) && v > 0) meta.focal_mm = v;
    if (tiff.text(exif, 0x9003, s)) meta.datetime_original = s;
    if (tiff.text(exif, 0xA434, s)) meta.lens = s;
}

}  // namespace spkhost
