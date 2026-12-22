//! 集成终端：ConPTY 会话的打开、写入、缩放、关闭与历史。

use super::*;

impl DesktopService {
    pub async fn terminal_history(&self, task_id: Uuid) -> Result<String> {
        Ok(self
            .inner
            .store
            .setting(&format!("terminal_hist:{task_id}"))
            .await?
            .and_then(|v| v.as_str().map(str::to_owned))
            .unwrap_or_default())
    }

    pub async fn terminal_open(&self, task_id: Uuid, cols: u16, rows: u16) -> Result<Uuid> {
        self.terminal_open_shell(task_id, cols, rows, None).await
    }

    pub async fn terminal_open_shell(
        &self,
        task_id: Uuid,
        cols: u16,
        rows: u16,
        shell: Option<String>,
    ) -> Result<Uuid> {
        ensure!(cols > 0 && rows > 0, "终端尺寸必须大于 0");
        let (_, _, root) = self.task_root(task_id).await?;
        let size = PtySize {
            cols,
            rows,
            ..Default::default()
        };
        let mut terminal = Terminal::spawn_shell(shell.as_deref(), root, size)?;
        let mut reader = terminal.take_reader()?;
        let writer = std::mem::replace(&mut terminal.writer, Box::new(std::io::sink()));
        let writer = Arc::new(StdMutex::new(writer));
        let cancellation = terminal.session.cancellation();
        let terminal = Arc::new(StdMutex::new(terminal));
        let terminal_id = Uuid::new_v4();
        self.inner.terminals.lock().await.insert(
            terminal_id,
            TerminalEntry {
                cancellation,
                writer,
                terminal,
            },
        );
        let weak = Arc::downgrade(&self.inner);
        let handle = tokio::runtime::Handle::current();
        std::thread::Builder::new()
            .name(format!("sonnet-pty-{terminal_id}"))
            .spawn(move || {
                let mut buf = [0u8; 4096];
                let mut pending_utf8 = Vec::new();
                let mut history = String::new();
                const MAX_HIST: usize = 64 * 1024;
                loop {
                    let result = reader.read(&mut buf);
                    let Some(inner) = weak.upgrade() else { return };
                    let service = Self { inner };
                    match result {
                        Ok(0) => {
                            if !pending_utf8.is_empty() {
                                let tail = decode_utf8_chunk(&mut pending_utf8, &[]);
                                let data = if pending_utf8.is_empty() {
                                    tail
                                } else {
                                    format!("{tail}\u{FFFD}")
                                };
                                if !data.is_empty() {
                                    history.push_str(&data);
                                    service.emit_terminal(TerminalOutputEvent {
                                        terminal_id,
                                        task_id,
                                        data,
                                        closed: false,
                                    });
                                }
                            }
                            service.emit_terminal(TerminalOutputEvent {
                                terminal_id,
                                task_id,
                                data: String::new(),
                                closed: true,
                            });
                            break;
                        }
                        Ok(n) => {
                            let data = decode_utf8_chunk(&mut pending_utf8, &buf[..n]);
                            if !data.is_empty() {
                                history.push_str(&data);
                                if history.len() > MAX_HIST {
                                    let drop_to =
                                        history.ceil_char_boundary(history.len() - MAX_HIST);
                                    history.drain(..drop_to);
                                }
                                service.emit_terminal(TerminalOutputEvent {
                                    terminal_id,
                                    task_id,
                                    data,
                                    closed: false,
                                });
                            }
                        }
                        Err(err) => {
                            service.emit_terminal(TerminalOutputEvent {
                                terminal_id,
                                task_id,
                                data: format!("\r\n[终端读取错误: {err}]\r\n"),
                                closed: true,
                            });
                            break;
                        }
                    }
                }
                handle.spawn(async move {
                    if let Some(inner) = weak.upgrade() {
                        inner.terminals.lock().await.remove(&terminal_id);
                        if !history.is_empty() {
                            let _ = inner
                                .store
                                .save_setting(
                                    &format!("terminal_hist:{task_id}"),
                                    &serde_json::json!(history),
                                )
                                .await;
                        }
                    }
                });
            })
            .map_err(|e| anyhow!("启动终端读取线程失败: {e}"))?;
        Ok(terminal_id)
    }

    pub async fn terminal_write(&self, terminal_id: Uuid, data: String) -> Result<()> {
        let writer = self
            .inner
            .terminals
            .lock()
            .await
            .get(&terminal_id)
            .map(|e| e.writer.clone())
            .context("终端不存在或已关闭")?;
        tokio::task::spawn_blocking(move || {
            let mut w = writer.lock().map_err(|_| anyhow!("终端写入锁已损坏"))?;
            w.write_all(data.as_bytes())?;
            w.flush()?;
            Ok::<_, anyhow::Error>(())
        })
        .await?
    }

    pub async fn terminal_resize(&self, terminal_id: Uuid, cols: u16, rows: u16) -> Result<()> {
        ensure!(cols > 0 && rows > 0, "终端尺寸必须大于 0");
        let term = self
            .inner
            .terminals
            .lock()
            .await
            .get(&terminal_id)
            .map(|e| e.terminal.clone())
            .context("终端不存在或已关闭")?;
        tokio::task::spawn_blocking(move || {
            let t = term.lock().map_err(|_| anyhow!("终端锁已损坏"))?;
            t.resize(PtySize {
                cols,
                rows,
                ..Default::default()
            })
        })
        .await?
    }

    pub async fn terminal_close(&self, terminal_id: Uuid) -> Result<()> {
        if let Some(entry) = self.inner.terminals.lock().await.remove(&terminal_id) {
            entry.cancellation.cancel();
        }
        Ok(())
    }
}
