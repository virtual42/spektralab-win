#pragma once

#include <algorithm>
#include <atomic>
#include <chrono>
#include <thread>

namespace spk {

enum class PreviewPace { full, balanced, low };

// Only the worker handling an editor request participates. Export and other
// engine clients keep their own resource policy. The reader can change pace
// while a render is running, including when the window loses focus.
class PreviewWorkload {
public:
    using Clock = std::chrono::steady_clock;

    PreviewWorkload(const std::atomic<PreviewPace>& policy, bool interactive)
        : policy_(policy), interactive_(interactive), previous_(current_) { current_ = this; }
    ~PreviewWorkload() { current_ = previous_; }
    PreviewWorkload(const PreviewWorkload&) = delete;
    PreviewWorkload& operator=(const PreviewWorkload&) = delete;

    static unsigned workers(unsigned available) {
        if (!current_) return available;
        switch (current_->policy_.load(std::memory_order_relaxed)) {
        case PreviewPace::low: return std::clamp(available / 4, 1u, 2u);
        case PreviewPace::balanced: return std::clamp(available / 2, 1u, 4u);
        default: return available;
        }
    }

    static PreviewWorkload* paced() {
        if (!current_) return nullptr;
        const auto pace = current_->policy_.load(std::memory_order_relaxed);
        return pace == PreviewPace::low || (pace == PreviewPace::balanced && !current_->interactive_)
            ? current_ : nullptr;
    }

    // Account only for completed submissions; CPU work and natural gaps already
    // give the GPU time back. A short bounded sleep keeps cancellation responsive.
    void completed(Clock::time_point start) {
        using namespace std::chrono;
        const auto now = Clock::now();
        if (busy_ == Clock::duration::zero()) window_ = start;
        busy_ += now - start;
        if (busy_ < milliseconds(10)) return;
        const auto pace = policy_.load(std::memory_order_relaxed);
        const auto target = pace == PreviewPace::low ? busy_ * 3 :
            pace == PreviewPace::balanced && !interactive_ ? busy_ + busy_ / 2 : busy_;
        const auto gap = std::min<Clock::duration>(milliseconds(40), target - (now - window_));
        if (gap > Clock::duration::zero()) {
            std::this_thread::sleep_for(gap);
            yielded_ += Clock::now() - now;
        }
        busy_ = Clock::duration::zero();
    }

    static double yielded_ms() {
        return current_ ? std::chrono::duration<double,std::milli>(current_->yielded_).count() : 0.0;
    }

private:
    inline static thread_local PreviewWorkload* current_ = nullptr;
    const std::atomic<PreviewPace>& policy_;
    bool interactive_;
    PreviewWorkload* previous_;
    Clock::time_point window_{};
    Clock::duration busy_{}, yielded_{};
};

} // namespace spk
