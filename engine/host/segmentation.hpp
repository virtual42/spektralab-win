#pragma once
#include "image_io.hpp"
#include "core/json.hpp"
#include <functional>
#include <memory>
namespace spkhost {
// Result caches are confined to the serial CPU recognition worker. The host
// retains one decoded guide and the most recently parsed person.
struct SmartModelCache;
struct RecognitionCache {
    std::shared_ptr<SmartModelCache> smart;
    spk::Json detections;
    int face_index = -1;
    std::vector<uint8_t> face_labels;
};
// Uses only the bundled CPU model. Never downloads models or sends pixels.
spk::Json smart_mask(RecognitionCache& cache,const Rgba8& source,const std::filesystem::path& resources,const std::filesystem::path& photo,const spk::Json& recipe,const std::function<bool()>& cancelled);
bool segmentation_available(const std::filesystem::path& resources);
bool segmentation_runtime_available(const std::filesystem::path& resources);
std::filesystem::path model_file(const char* name, const std::filesystem::path& bundled);
spk::Json segment_instances(RecognitionCache& cache,const Rgba8& source,const std::filesystem::path& resources,const std::function<bool()>& cancelled);
}
