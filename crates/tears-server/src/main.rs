//! Tears server entry point.

use std::io;
use std::time::Duration;

use tears_core::{DEFAULT_TICK_INTERVAL, TickClock};
use tears_server::Config;
use tears_server::conn::{self, Shared};
use tokio::net::TcpListener;
use tokio::time::{MissedTickBehavior, interval};
use tracing::{info, warn};

const BENCH_SAMPLE_TICKS: usize = 20;

#[tokio::main]
async fn main() -> io::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()),
        )
        .init();

    let mut config = Config::default();
    if let Some(addr) = std::env::args().nth(1) {
        config.bind = addr.parse().map_err(|e| io::Error::new(io::ErrorKind::InvalidInput, e))?;
    }
    apply_benchmark_settings(&mut config)?;
    let listener = TcpListener::bind(config.bind).await?;
    info!(addr = %config.bind, version = conn::VERSION_NAME, max_players = config.max_players, "Tears listening");

    let shared = Shared::new(config);
    let benchmark_metrics = std::env::var("TEARS_BENCH_METRICS").is_ok_and(|value| value == "1");

    // The current tick contains no game simulation; work time and scheduler lag are reported
    // separately so the benchmark does not mistake an empty loop for real simulation capacity.
    tokio::spawn(async move {
        let mut clock = TickClock::new(DEFAULT_TICK_INTERVAL);
        let mut timer = interval(DEFAULT_TICK_INTERVAL);
        timer.set_missed_tick_behavior(MissedTickBehavior::Delay);
        let mut work_samples = Vec::with_capacity(BENCH_SAMPLE_TICKS);
        let mut lag_samples = Vec::with_capacity(BENCH_SAMPLE_TICKS);
        let mut over_budget = 0_u64;
        loop {
            let scheduled_at = timer.tick().await;
            let started = clock.begin();
            let report = clock.finish(started);
            let scheduler_lag = tokio::time::Instant::now().duration_since(scheduled_at);
            if report.over_budget() {
                warn!(tick = report.number, "tick over budget");
            }
            if benchmark_metrics {
                work_samples.push(report.elapsed);
                lag_samples.push(scheduler_lag);
                over_budget += u64::from(report.over_budget());
                if work_samples.len() == BENCH_SAMPLE_TICKS {
                    println!(
                        "TEARS_TICK_METRIC samples={} tick={} work_p50_ms={:.6} work_p95_ms={:.6} work_p99_ms={:.6} scheduler_lag_p50_ms={:.3} scheduler_lag_p95_ms={:.3} scheduler_lag_p99_ms={:.3} over_budget={}",
                        BENCH_SAMPLE_TICKS,
                        report.number,
                        percentile_ms(&work_samples, 50),
                        percentile_ms(&work_samples, 95),
                        percentile_ms(&work_samples, 99),
                        percentile_ms(&lag_samples, 50),
                        percentile_ms(&lag_samples, 95),
                        percentile_ms(&lag_samples, 99),
                        over_budget,
                    );
                    work_samples.clear();
                    lag_samples.clear();
                    over_budget = 0;
                }
            }
        }
    });

    tokio::select! {
        served = conn::serve(listener, shared) => served,
        _ = tokio::signal::ctrl_c() => {
            info!("shutting down");
            Ok(())
        }
    }
}

fn apply_benchmark_settings(config: &mut Config) -> io::Result<()> {
    if let Ok(value) = std::env::var("TEARS_MAX_PLAYERS") {
        let max_players = value.parse::<usize>().map_err(|error| {
            io::Error::new(
                io::ErrorKind::InvalidInput,
                format!("invalid TEARS_MAX_PLAYERS: {error}"),
            )
        })?;
        if !(1..=10_000).contains(&max_players) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "TEARS_MAX_PLAYERS must be between 1 and 10000",
            ));
        }
        config.max_players = max_players;
        config.max_connections = config.max_connections.max(max_players.saturating_add(16));
    }

    if let Ok(value) = std::env::var("TEARS_VIEW_DISTANCE") {
        let view_distance = value.parse::<u8>().map_err(|error| {
            io::Error::new(
                io::ErrorKind::InvalidInput,
                format!("invalid TEARS_VIEW_DISTANCE: {error}"),
            )
        })?;
        if !(1..=32).contains(&view_distance) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "TEARS_VIEW_DISTANCE must be between 1 and 32",
            ));
        }
        config.view_distance = view_distance;
    }
    Ok(())
}

fn percentile_ms(samples: &[Duration], percentile: usize) -> f64 {
    if samples.is_empty() {
        return 0.0;
    }
    let mut sorted = samples.to_vec();
    sorted.sort_unstable();
    let rank = sorted.len().saturating_mul(percentile.min(100)).div_ceil(100).max(1);
    sorted[rank.min(sorted.len()) - 1].as_secs_f64() * 1000.0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn percentile_uses_nearest_rank_and_handles_empty_samples() {
        let samples = [
            Duration::from_millis(1),
            Duration::from_millis(2),
            Duration::from_millis(3),
            Duration::from_millis(4),
        ];
        assert_eq!(percentile_ms(&samples, 50), 2.0);
        assert_eq!(percentile_ms(&samples, 95), 4.0);
        assert_eq!(percentile_ms(&[], 99), 0.0);
    }
}
