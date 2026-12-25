#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::{Manager, RunEvent};
use std::fs::{self, OpenOptions};
use std::io::{self, BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

fn log_directory() -> PathBuf {
    if let Ok(directory) = std::env::var("FOOD_SYSTEM_LOG_DIR") {
        if !directory.trim().is_empty() {
            return PathBuf::from(directory);
        }
    }
    if let Ok(directory) = std::env::var("FOOD_SYSTEM_DATA_DIR") {
        if !directory.trim().is_empty() {
            return PathBuf::from(directory).join("logs");
        }
    }
    std::env::temp_dir().join("food-system-logs")
}

fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let day_of_era = z - era * 146_097;
    let year_of_era = (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let mut year = year_of_era + era * 400;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_prime = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_prime + 2) / 5 + 1;
    let month = if month_prime < 10 { month_prime + 3 } else { month_prime - 9 };
    if month <= 2 {
        year += 1;
    }
    (year, month as u32, day as u32)
}

fn current_time_parts() -> io::Result<(String, String)> {
    let duration = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|error| io::Error::new(io::ErrorKind::Other, error.to_string()))?;
    let seconds = duration.as_secs();
    let (year, month, day) = civil_from_days((seconds / 86_400) as i64);
    let day_seconds = seconds % 86_400;
    let timestamp = format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        day_seconds / 3600,
        (day_seconds % 3_600) / 60,
        day_seconds % 60
    );
    let date = format!("{year:04}-{month:02}-{day:02}");
    Ok((timestamp, date))
}

fn json_escape(value: &str) -> String {
    let mut escaped = String::with_capacity(value.len());
    for character in value.chars() {
        match character {
            '"' => escaped.push_str("\\\""),
            '\\' => escaped.push_str("\\\\"),
            '\n' => escaped.push_str("\\n"),
            '\r' => escaped.push_str("\\r"),
            '\t' => escaped.push_str("\\t"),
            control if (control as u32) < 0x20 => escaped.push_str(&format!("\\u{:04x}", control as u32)),
            other => escaped.push(other),
        }
    }
    escaped
}

fn write_tauri_log(level: &str, message: &str, data: Option<&str>) -> io::Result<()> {
    let directory = log_directory();
    fs::create_dir_all(&directory)?;
    let (timestamp, date) = current_time_parts()?;
    let path = directory.join(format!("tauri-{date}.log"));
    let mut file = OpenOptions::new().create(true).append(true).open(path)?;
    let data_part = match data {
        Some(value) => format!(",\"data\":\"{}\"", json_escape(value)),
        None => String::new(),
    };
    writeln!(
        file,
        "{{\"timestamp\":\"{}\",\"source\":\"tauri\",\"level\":\"{}\",\"message\":\"{}\"{}}}",
        timestamp,
        json_escape(level),
        json_escape(message),
        data_part
    )
}

fn tauri_log(level: &str, message: &str, data: Option<&str>) {
    let _ = write_tauri_log(level, message, data);
}


struct LocalAccessToken {
    value: String,
    api_ready: Arc<AtomicBool>,
}
struct BackendProcess(Mutex<Option<Child>>);

fn load_or_create_secret_key(secret_path: &Path) -> Result<String, Box<dyn std::error::Error>> {
    match fs::read_to_string(secret_path) {
        Ok(value) => return Ok(value.trim().to_string()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {},
        Err(error) => return Err(Box::new(error)),
    }

    let backup_dir = secret_path.parent().ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "Missing data directory"))?.join("backups");
    match fs::read_dir(backup_dir) {
        Ok(entries) => {
            for entry in entries {
                if entry?.file_name().to_string_lossy().ends_with(".sqlite.enc") {
                    return Err(io::Error::new(io::ErrorKind::NotFound, "Encrypted backups exist but secret.key is missing. Restore the original key before starting.").into());
                }
            }
        },
        Err(error) if error.kind() == io::ErrorKind::NotFound => {},
        Err(error) => return Err(error.into()),
    }

    let mut key_bytes = [0u8; 32];
    getrandom::fill(&mut key_bytes).map_err(|error| io::Error::new(io::ErrorKind::Other, error.to_string()))?;
    let key = key_bytes.iter().map(|byte| format!("{byte:02x}")).collect::<String>();
    let mut nonce = [0u8; 16];
    getrandom::fill(&mut nonce).map_err(|error| io::Error::new(io::ErrorKind::Other, error.to_string()))?;
    let nonce_text = nonce.iter().map(|byte| format!("{byte:02x}")).collect::<String>();
    let temp_path = secret_path.with_file_name(format!("secret.key.{}.{}.tmp", std::process::id(), nonce_text));

    let mut temp_created = false;
    let create_result = (|| -> io::Result<String> {
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&temp_path)?;
        temp_created = true;
        file.write_all(key.as_bytes())?;
        file.sync_all()?;
        match fs::hard_link(&temp_path, secret_path) {
            Ok(()) => Ok(key.clone()),
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                fs::read_to_string(secret_path).map(|value| value.trim().to_string())
            }
            Err(error) => Err(error),
        }
    })();
    let cleanup_result = if temp_created { fs::remove_file(&temp_path) } else { Ok(()) };
    match create_result {
        Ok(value) => {
            cleanup_result?;
            Ok(value)
        }
        Err(error) => {
            let _ = cleanup_result;
            Err(Box::new(error))
        }
    }
}

#[tauri::command]
fn app_info() -> &'static str {
    "Food System"
}

#[tauri::command]
fn local_access_token(token: tauri::State<'_, LocalAccessToken>) -> Result<String, String> {
    #[cfg(debug_assertions)]
    { let _ = token; Ok(String::new()) }
    #[cfg(not(debug_assertions))]
    {
        if !token.api_ready.load(Ordering::Acquire) {
            return Err("The local API is not ready yet".into());
        }
        Ok(token.value.clone())
    }
}

#[tauri::command]
fn public_menu_base_url() -> String {
    std::env::var("FOOD_SYSTEM_PUBLIC_MENU_URL")
        .unwrap_or_default()
        .trim()
        .trim_end_matches('/')
        .to_string()
}

#[tauri::command]
fn install_update(
    url: String,
    sha256: String,
    signature: String,
    public_key: String,
    version: String,
    app: tauri::AppHandle,
) -> Result<String, String> {
    if !url.starts_with("https://") {
        return Err("Update URL must use HTTPS".into());
    }
    if sha256.len() != 64 || !sha256.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err("Update hash is invalid".into());
    }
    let resource_dir = app.path().resource_dir().map_err(|error| error.to_string())?;
    let data_dir = app.path().app_data_dir().map_err(|error| error.to_string())?;
    fs::create_dir_all(&data_dir).map_err(|error| error.to_string())?;
    #[cfg(target_os = "windows")]
    let bundled_node = resource_dir.join("desktop").join("runtime").join("node.exe");
    #[cfg(not(target_os = "windows"))]
    let bundled_node = resource_dir.join("desktop").join("runtime").join("node");
    if !bundled_node.is_file() {
        return Err("The bundled Node.js runtime was not found. Repair the installation.".into());
    }
    let installer = resource_dir.join("desktop").join("install-update.mjs");
    let output = Command::new(bundled_node)
        .arg(installer)
        .arg(&url)
        .arg(&sha256)
        .arg(&signature)
        .arg(&public_key)
        .arg(&version)
        .arg(&data_dir)
        .current_dir(&resource_dir)
        .output()
        .map_err(|error| error.to_string())?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    if !url.starts_with("https://") {
        return Err("Only HTTPS URLs can be opened".into());
    }
    #[cfg(target_os = "windows")]
    let result = Command::new("cmd").args(["/C", "start", "", &url]).spawn();
    #[cfg(target_os = "macos")]
    let result = Command::new("open").arg(&url).spawn();
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let result = Command::new("xdg-open").arg(&url).spawn();
    result.map(|_| ()).map_err(|error| error.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![app_info, local_access_token, public_menu_base_url, open_external_url, install_update])
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { .. } = event {
                window.app_handle().exit(0);
            }
        })
        .setup(|app| {
            tauri_log("info", "Tauri setup started", None);
            let mut token_bytes = [0u8; 32];
            getrandom::fill(&mut token_bytes).map_err(|error| format!("Could not create the local access token: {error}"))?;
            let local_access_token = token_bytes.iter().map(|byte| format!("{byte:02x}")).collect::<String>();
            let api_ready = Arc::new(AtomicBool::new(false));
            app.manage(LocalAccessToken { value: local_access_token.clone(), api_ready: Arc::clone(&api_ready) });
            app.manage(BackendProcess(Mutex::new(None)));
            #[cfg(not(debug_assertions))]
            {
                let resource_dir = app.path().resource_dir()?;
                let app_data_dir = app.path().app_data_dir()?;
                fs::create_dir_all(&app_data_dir)?;
                if std::env::var_os("FOOD_SYSTEM_LOG_DIR").is_none() {
                    std::env::set_var("FOOD_SYSTEM_LOG_DIR", app_data_dir.join("logs"));
                }
                let secret_path = app_data_dir.join("secret.key");
                let secret_key = match load_or_create_secret_key(&secret_path) {
                    Ok(value) => value,
                    Err(error) => {
                        tauri_log("error", "Could not load the local encryption key", Some(&error.to_string()));
                        return Err(format!("Could not load the local encryption key: {error}").into());
                    }
                };
                let launcher = resource_dir.join("desktop").join("launcher.mjs");
                #[cfg(target_os = "windows")]
                let bundled_node = resource_dir.join("desktop").join("runtime").join("node.exe");
                #[cfg(not(target_os = "windows"))]
                let bundled_node = resource_dir.join("desktop").join("runtime").join("node");
                if !bundled_node.is_file() {
                    return Err("The bundled Node.js runtime was not found. Repair the installation.".into());
                }
                let mut child = match Command::new(bundled_node)
                    .arg(&launcher)
                    .current_dir(&resource_dir)
                    .env("NODE_ENV", "production")
                    .env("FOOD_SYSTEM_SECRET_KEY", secret_key.trim())
                    .env("FOOD_SYSTEM_LOCAL_ACCESS_TOKEN", &local_access_token)
                    .env("FOOD_SYSTEM_DATA_DIR", &app_data_dir)
                    .env("FOOD_SYSTEM_PARENT_PID", std::process::id().to_string())
                    .env("FOOD_SYSTEM_TAURI_CONTROL", "1")
                    .stdin(Stdio::piped())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::inherit())
                    .spawn()
                {
                    Ok(child) => {
                        tauri_log("info", "Local launcher started", None);
                        child
                    }
                    Err(error) => {
                        tauri_log("error", "Could not start the local backend", Some(&error.to_string()));
                        return Err(format!("Could not start the local backend: {error}").into());
                    }
                };
                let launcher_stdout = child.stdout.take().ok_or("Could not monitor local API startup")?;
                let readiness = Arc::clone(&api_ready);
                std::thread::spawn(move || {
                    for line in BufReader::new(launcher_stdout).lines() {
                        match line {
                            Ok(line) if line.trim() == "FOOD_SYSTEM_API_LISTENING" => {
                                readiness.store(true, Ordering::Release);
                                tauri_log("info", "Local API reported listening", None);
                            }
                            Ok(line) if line.trim() == "FOOD_SYSTEM_API_STOPPING" => {
                                readiness.store(false, Ordering::Release);
                                tauri_log("info", "Local API reported stopping", None);
                            }
                            Ok(_) => {},
                            Err(_) => break,
                        }
                    }
                    readiness.store(false, Ordering::Release);
                });
                if let Some(state) = app.try_state::<BackendProcess>() {
                    if let Ok(mut process) = state.0.lock() {
                        *process = Some(child);
                    }
                }
            }
            if let Some(window) = app.get_webview_window("main") {
                window.set_title("Food System")?;
                let app_icon = tauri::image::Image::from_bytes(include_bytes!("../icons/icon.png"))?;
                window.set_icon(app_icon)?;
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Could not build Food System")
        .run(|app_handle, event| {
            if let RunEvent::Exit = event {
                tauri_log("info", "Application exit requested", None);
                if let Some(state) = app_handle.try_state::<BackendProcess>() {
                    if let Ok(mut process) = state.0.lock() {
                        if let Some(child) = process.as_mut() {
                            if let Some(input) = child.stdin.as_mut() {
                                let _ = input.write_all(b"{\"type\":\"shutdown\"}\n");
                                let _ = input.flush();
                            }
                            let deadline = Instant::now() + Duration::from_secs(450);
                            loop {
                                match child.try_wait() {
                                    Ok(Some(_)) => break,
                                    Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(100)),
                                    _ => {
                                        // Keep the database safe if shutdown stalls. Terminate only
                                        // the launcher after the operation-drain window.
                                        let _ = child.kill();
                                        let _ = child.wait();
                                        break;
                                    }
                                }
                            }
                        }
                    }
                }
            }
        });
}
