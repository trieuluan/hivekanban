//! Pause destructive inactivity decisions across machine sleep or an executor
//! runtime pause. A wall-clock jump can only extend protection, never stop a run.
use std::time::{Duration, Instant, SystemTime};

const GAP: Duration = Duration::from_secs(30);
const RECOVERY: Duration = Duration::from_secs(120);

pub struct WakeGuard {
    tick: Instant,
    wall: SystemTime,
    until: Option<Instant>,
    paused: Duration,
}

impl WakeGuard {
    pub fn new() -> Self {
        Self {
            tick: Instant::now(),
            wall: SystemTime::now(),
            until: None,
            paused: Duration::ZERO,
        }
    }

    /// Sample at least once every 15 seconds and immediately before expiry.
    pub fn recovering(&mut self) -> bool {
        self.sample(Instant::now(), SystemTime::now())
    }

    /// Move watchdog baselines by the part of the pause counted by Instant.
    /// A clock that froze during suspend needs no adjustment.
    pub fn take_pause(&mut self) -> Duration {
        std::mem::take(&mut self.paused)
    }

    fn sample(&mut self, now: Instant, wall: SystemTime) -> bool {
        // Instant may exclude suspend time on macOS. Other platforms can
        // include it. Neither clock alone is sufficient across platforms.
        let elapsed = now.saturating_duration_since(self.tick);
        let wall_elapsed = wall.duration_since(self.wall).unwrap_or_default();
        if elapsed >= GAP
            || wall_elapsed >= GAP
            || wall_elapsed.saturating_sub(elapsed) > Duration::from_secs(2)
        {
            self.paused += elapsed;
            self.until = Some(now + RECOVERY);
        }
        self.tick = now;
        self.wall = wall;
        self.until.is_some_and(|until| now < until)
    }
}

impl Default for WakeGuard {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn overnight_suspend_with_and_without_monotonic_clock_pause() {
        for slept in [0, 28800] {
            let mut guard = WakeGuard::new();
            let tick = guard.tick;
            let wall = guard.wall;
            for seconds in (15..=600).step_by(15) {
                let dt = Duration::from_secs(seconds);
                assert!(!guard.sample(tick + dt, wall + dt));
            }
            let awake = tick + Duration::from_secs(600 + slept);
            let morning = wall + Duration::from_secs(600 + 28800);
            for seconds in (0..=120).step_by(5) {
                let dt = Duration::from_secs(seconds);
                assert_eq!(guard.sample(awake + dt, morning + dt), seconds < 120);
            }
            assert_eq!(guard.take_pause(), Duration::from_secs(slept));
            assert_eq!(guard.take_pause(), Duration::ZERO);
            assert!(guard.sample(
                awake + Duration::from_secs(125),
                morning + Duration::from_secs(3600)
            ));
        }
    }
}
