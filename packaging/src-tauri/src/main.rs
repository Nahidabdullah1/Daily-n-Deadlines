// Daily & Deadlines — Windows shell (Tauri 2).
//
// The whole app is the web bundle (../dist-web, same code as the Space and
// the APK). Rust does exactly three things the webview cannot:
//   oauth_listen  bind 127.0.0.1 on a free port, return the port
//   open_url      open the Google consent page in the system browser
//   oauth_wait    accept the loopback redirect, return its query string
// The PKCE exchange itself happens in TypeScript
// (client/src/lib/drive/auth.ts) — no token ever touches Rust.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::Mutex;
use std::time::Duration;

struct OAuthState {
    listener: Mutex<Option<TcpListener>>,
}

/// Bind the loopback listener first so the frontend knows the port to put
/// in the redirect_uri (Google desktop clients allow any loopback port).
#[tauri::command]
fn oauth_listen(state: tauri::State<'_, OAuthState>) -> Result<u16, String> {
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    *state.listener.lock().map_err(|e| e.to_string())? = Some(listener);
    Ok(port)
}

/// Open a URL in the system browser (never an embedded webview — Google
/// blocks OAuth in embedded webviews, and the system browser is safer).
#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    if !url.starts_with("https://accounts.google.com/") {
        return Err("Refusing to open a non-Google URL.".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        // cmd.exe re-parses its command line: an unescaped & in the OAuth
        // URL would truncate it and run the rest as a separate command.
        // Quote the URL and caret-escape & so cmd passes it through whole.
        let escaped = format!("\"{}\"", url.replace('&', "^&"));
        std::process::Command::new("cmd")
            .args(["/C", "start", "", &escaped])
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&url)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(&url)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Wait (up to 5 minutes) for Google to redirect the browser to
/// http://127.0.0.1:<port>/oauth2redirect?code=... and return the query.
#[tauri::command]
async fn oauth_wait(state: tauri::State<'_, OAuthState>) -> Result<String, String> {
    let listener = state
        .listener
        .lock()
        .map_err(|e| e.to_string())?
        .take()
        .ok_or_else(|| "oauth_listen was not called first.".to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        listener
            .set_nonblocking(false)
            .map_err(|e| e.to_string())?;
        let deadline = std::time::Instant::now() + Duration::from_secs(300);
        loop {
            if std::time::Instant::now() > deadline {
                return Err("Timed out waiting for Google sign-in (5 minutes).".to_string());
            }
            // Poll with a short accept timeout via nonblocking + sleep, so
            // the deadline above is honoured even if nobody connects.
            listener.set_nonblocking(true).map_err(|e| e.to_string())?;
            match listener.accept() {
                Ok((mut stream, _)) => {
                    // Never block forever on a silent connection, and read
                    // until the header block ends (long redirect URLs can
                    // exceed one 8 KiB read).
                    let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
                    let mut raw: Vec<u8> = Vec::new();
                    let mut buf = [0u8; 4096];
                    loop {
                        match stream.read(&mut buf) {
                            Ok(0) => break,
                            Ok(n) => {
                                raw.extend_from_slice(&buf[..n]);
                                if raw.windows(4).any(|w| w == b"\r\n\r\n") || raw.len() > 65536 {
                                    break;
                                }
                            }
                            Err(_) => break,
                        }
                    }
                    let request = String::from_utf8_lossy(&raw).to_string();
                    let path = request
                        .lines()
                        .next()
                        .and_then(|line| line.split_whitespace().nth(1))
                        .unwrap_or("")
                        .to_string();
                    let body = "<!doctype html><html><body style=\"font-family:system-ui;text-align:center;padding:3rem\">\
                        <h2>Daily &amp; Deadlines is connected to Google Drive.</h2>\
                        <p>You can close this tab and return to the app.</p></body></html>";
                    let response = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = stream.write_all(response.as_bytes());
                    // Only the real redirect counts — a stray local
                    // request with some other path must not end sign-in.
                    if path.starts_with("/oauth2redirect") {
                        if let Some(query) = path.split_once('?').map(|(_, q)| q.to_string()) {
                            return Ok(query);
                        }
                    }
                    // Favicon or stray request: keep waiting for the redirect.
                }
                Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(200));
                }
                Err(e) => return Err(e.to_string()),
            }
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

fn main() {
    tauri::Builder::default()
        .manage(OAuthState {
            listener: Mutex::new(None),
        })
        .invoke_handler(tauri::generate_handler![oauth_listen, open_url, oauth_wait])
        .run(tauri::generate_context!())
        .expect("error while running Daily & Deadlines");
}
