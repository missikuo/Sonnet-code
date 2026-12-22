use super::*;
use serde_json::Map;

impl Protocol {
    pub(super) fn request_elicitation(
        &mut self,
        id: &Value,
        request: &Value,
        out: &mut Vec<Effect>,
    ) -> Result<()> {
        ensure!(
            id.is_i64() || id.as_str().is_some_and(|id| !id.is_empty()),
            "MCP 请求标识无效"
        );
        if !self.seen.insert(id.clone()) {
            return Ok(());
        }
        let schema = request
            .get("requestedSchema")
            .or_else(|| request.get("requested_schema"));
        let mut message = format!(
            "{}\n{}",
            request["serverName"]
                .as_str()
                .or_else(|| request["mcp_server_name"].as_str())
                .unwrap_or("MCP"),
            request["message"].as_str().unwrap_or_default(),
        );
        let questions = if request["mode"] == "url" {
            request["url"]
                .as_str()
                .filter(|url| {
                    (url.starts_with("https://") || url.starts_with("http://"))
                        && !url.chars().any(char::is_control)
                })
                .map(|url| {
                    message.push('\n');
                    message.push_str(url);
                    Vec::new()
                })
        } else {
            schema.and_then(elicitation_questions)
        };
        if let Some(questions) = questions.filter(|_| self.phase == Phase::Running) {
            self.pending_input.insert(
                id.clone(),
                PendingInput {
                    questions: questions.clone(),
                    input: schema.cloned().unwrap_or(Value::Null),
                    elicitation: true,
                    dynamic: false,
                },
            );
            out.push(Effect::UserInput {
                id: id.clone(),
                questions,
                message,
            });
        } else {
            out.push(Effect::Send(self.elicitation_reply(id, "cancel", None)));
        }
        Ok(())
    }

    pub(super) fn elicitation_reply(
        &self,
        id: &Value,
        action: &str,
        content: Option<Map<String, Value>>,
    ) -> Value {
        let mut response = json!({"action":action});
        if let Some(content) = content {
            response["content"] = Value::Object(content);
        }
        if self.cfg.provider == ProviderKind::Codex {
            json!({"jsonrpc":"2.0","id":id,"result":response})
        } else {
            json!({"type":"control_response","response":{"subtype":"success","request_id":id,"response":response}})
        }
    }
}

fn elicitation_questions(schema: &Value) -> Option<Vec<InputQuestion>> {
    if schema["type"] != "object" {
        return None;
    }
    let required = schema["required"].as_array();
    schema["properties"]
        .as_object()?
        .iter()
        .map(|(id, field)| {
            let kind = field["type"].as_str()?;
            let multiple = kind == "array";
            let enumeration = if multiple {
                &field["items"]["enum"]
            } else {
                &field["enum"]
            };
            let labels = match kind {
                "boolean" => vec!["true", "false"],
                "string" | "integer" | "number" | "array" => match enumeration.as_array() {
                    Some(values) => values
                        .iter()
                        .map(Value::as_str)
                        .collect::<Option<Vec<_>>>()?,
                    None => Vec::new(),
                },
                _ => return None,
            };
            if multiple && labels.is_empty() {
                return None;
            }
            let options: Vec<_> = labels
                .into_iter()
                .map(|label| InputOption {
                    label: label.to_owned(),
                    description: String::new(),
                })
                .collect();
            Some(InputQuestion {
                id: id.clone(),
                header: field["title"].as_str().unwrap_or(id).to_owned(),
                question: field["description"]
                    .as_str()
                    .or_else(|| field["title"].as_str())
                    .unwrap_or(id)
                    .to_owned(),
                required: required.is_some_and(|required| required.iter().any(|name| name == id)),
                accepts_text: options.is_empty(),
                options,
                multiple,
            })
        })
        .collect()
}

pub(super) fn elicitation_content(
    schema: &Value,
    answers: BTreeMap<String, Vec<String>>,
) -> Result<Map<String, Value>> {
    answers
        .into_iter()
        .filter(|(_, values)| !values.is_empty())
        .map(|(id, values)| {
            let field = &schema["properties"][&id];
            let value = &values[0];
            let converted = match field["type"].as_str() {
                Some("boolean") => json!(value.parse::<bool>()?),
                Some("integer") => json!(value.parse::<i64>()?),
                Some("number") => {
                    let number = value.parse::<f64>()?;
                    ensure!(number.is_finite(), "数值无效");
                    json!(number)
                }
                Some("string") => json!(value),
                Some("array") => json!(values),
                _ => anyhow::bail!("不支持的 MCP 字段类型"),
            };
            if let Some(number) = converted.as_f64() {
                ensure!(
                    field["minimum"].as_f64().is_none_or(|min| number >= min)
                        && field["maximum"].as_f64().is_none_or(|max| number <= max),
                    "MCP 答案超出范围"
                );
            }
            Ok((id, converted))
        })
        .collect()
}
