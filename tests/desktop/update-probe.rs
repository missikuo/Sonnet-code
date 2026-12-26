use std::env;
use std::error::Error;
use std::fs::OpenOptions;
use std::io::{self, Write};
use std::time::Duration;
use tauri_plugin_updater::UpdaterExt;

fn record(message: &str) -> Result<(), Box<dyn Error + Send + Sync>> {
    let log = env::var_os("SONNET_UPDATE_PROBE_LOG")
        .ok_or_else(|| io::Error::other("missing upgrade log"))?;
    writeln!(
        OpenOptions::new().create(true).append(true).open(log)?,
        "{message}"
    )?;
    Ok(())
}

async fn verify(app: &tauri::AppHandle) -> Result<(), Box<dyn Error + Send + Sync>> {
    let baseline = env::var("SONNET_UPDATE_BASELINE")?;
    let candidate = env::var("SONNET_UPDATE_CANDIDATE")?;
    let actual = app.package_info().version.to_string();
    if actual != baseline {
        return Err(io::Error::other(format!("expected {baseline}, running {actual}")).into());
    }
    record(&format!("running {actual}"))?;
    let updater = app
        .updater_builder()
        .timeout(Duration::from_secs(30))
        .build()?;
    let update = updater
        .check()
        .await?
        .ok_or_else(|| io::Error::other("no newer release"))?;
    if update.version != candidate {
        return Err(
            io::Error::other(format!("expected {candidate}, found {}", update.version)).into(),
        );
    }
    record(&format!("detected {candidate}"))?;
    let bytes = update.download(|_, _| {}, || {}).await?;
    record(&format!("verified {candidate} {} bytes", bytes.len()))?;
    update.install(bytes)?;
    Err(io::Error::other("the Windows installer did not take over").into())
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let app = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                if let Err(error) = verify(&app).await {
                    let _ = record(&format!("failed: {error:#}"));
                    app.exit(1);
                }
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("start Windows update probe");
}
