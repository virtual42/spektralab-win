#pragma once
#include "pipeline/view.hpp"
#include "spektrafilm/spk_engine.h"
namespace spkhost {
// Decode only explicit watermark references. Cached by file size/write time;
// the request retains shared ownership while its render is in flight.
bool load_watermarks(spk_engine* engine, const spk::Json& document,
                     spk::view::Request& request, std::string& error);
}
