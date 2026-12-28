use std::borrow::Cow;

use console_static_text::ConsoleSize;
use console_static_text::ConsoleStaticText;
use console_static_text::TextItem;
use serde::Deserialize;
use wasm_bindgen::prelude::*;

#[derive(Deserialize)]
pub struct WasmTextItem {
  pub text: String,
  #[serde(rename = "hangingIndent")]
  pub hanging_indent: Option<f64>,
}

impl WasmTextItem {
  pub fn as_text_item(&self) -> TextItem<'_> {
    let indent = normalize_hanging_indent(self.hanging_indent);
    if indent == 0 {
      TextItem::Text(Cow::Borrowed(self.text.as_str()))
    } else {
      TextItem::HangingText {
        text: Cow::Borrowed(self.text.as_str()),
        indent,
      }
    }
  }
}

#[wasm_bindgen]
pub struct StaticTextContainer {
  text: ConsoleStaticText,
}

impl Default for StaticTextContainer {
  fn default() -> Self {
    Self::new()
  }
}

#[wasm_bindgen]
impl StaticTextContainer {
  #[wasm_bindgen(constructor)]
  pub fn new() -> Self {
    Self {
      text: ConsoleStaticText::new(|| ConsoleSize {
        cols: None,
        rows: None,
      }),
    }
  }

  pub fn render_text(
    &mut self,
    items: JsValue,
    cols: Option<f64>,
    rows: Option<f64>,
  ) -> Result<Option<String>, JsValue> {
    let items: Vec<WasmTextItem> = serde_wasm_bindgen::from_value(items)?;
    let size = to_console_size(cols, rows);
    if items.is_empty() {
      return Ok(self.text.render_clear_with_size(size));
    }
    let items = items.iter().map(|t| t.as_text_item()).collect::<Vec<_>>();
    Ok(self.text.render_items_with_size(items.iter(), size))
  }

  pub fn clear_text(
    &mut self,
    cols: Option<f64>,
    rows: Option<f64>,
  ) -> Option<String> {
    self
      .text
      .render_clear_with_size(to_console_size(cols, rows))
  }
}

#[wasm_bindgen]
pub fn static_text_render_once(
  items: JsValue,
  cols: Option<f64>,
  rows: Option<f64>,
) -> Result<Option<String>, JsValue> {
  let items: Vec<WasmTextItem> = serde_wasm_bindgen::from_value(items)?;
  if items.is_empty() {
    return Ok(None);
  }
  let items = items.iter().map(|t| t.as_text_item()).collect::<Vec<_>>();
  let size = to_console_size(cols, rows);
  let mut static_text = ConsoleStaticText::new(move || size);
  Ok(static_text.render_items(items.iter()))
}

#[wasm_bindgen]
pub fn strip_ansi_codes(text: String) -> String {
  console_static_text::ansi::strip_ansi_codes(&text).to_string()
}

fn to_console_size(cols: Option<f64>, rows: Option<f64>) -> ConsoleSize {
  ConsoleSize {
    cols: normalize_size_dim(cols),
    rows: normalize_size_dim(rows),
  }
}

fn normalize_size_dim(value: Option<f64>) -> Option<u16> {
  let value = value?;
  if value.is_nan() || value == f64::INFINITY {
    return None;
  }
  if value <= 0.0 {
    Some(0)
  } else if value >= u16::MAX as f64 {
    Some(u16::MAX)
  } else {
    Some(value as u16)
  }
}

fn normalize_hanging_indent(value: Option<f64>) -> u16 {
  let Some(value) = value else {
    return 0;
  };
  if !value.is_finite() || value <= 0.0 {
    0
  } else if value >= u16::MAX as f64 {
    u16::MAX
  } else {
    value as u16
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn test_normalize_size_dim() {
    assert_eq!(normalize_size_dim(None), None);
    assert_eq!(normalize_size_dim(Some(f64::NAN)), None);
    assert_eq!(normalize_size_dim(Some(f64::INFINITY)), None);
    assert_eq!(normalize_size_dim(Some(f64::NEG_INFINITY)), Some(0));
    assert_eq!(normalize_size_dim(Some(-5.0)), Some(0));
    assert_eq!(normalize_size_dim(Some(0.0)), Some(0));
    assert_eq!(normalize_size_dim(Some(80.9)), Some(80));
    assert_eq!(normalize_size_dim(Some(u16::MAX as f64)), Some(u16::MAX));
    assert_eq!(normalize_size_dim(Some(65536.0)), Some(u16::MAX));
  }

  #[test]
  fn test_normalize_hanging_indent() {
    assert_eq!(normalize_hanging_indent(None), 0);
    assert_eq!(normalize_hanging_indent(Some(f64::NAN)), 0);
    assert_eq!(normalize_hanging_indent(Some(f64::INFINITY)), 0);
    assert_eq!(normalize_hanging_indent(Some(f64::NEG_INFINITY)), 0);
    assert_eq!(normalize_hanging_indent(Some(-1.0)), 0);
    assert_eq!(normalize_hanging_indent(Some(0.0)), 0);
    assert_eq!(normalize_hanging_indent(Some(2.9)), 2);
    assert_eq!(normalize_hanging_indent(Some(65536.0)), u16::MAX);
  }
}
