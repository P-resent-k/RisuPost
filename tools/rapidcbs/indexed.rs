// RisuPost, GPL-3.0-or-later. Compiled into panpka/rapidcbs v0.3.2.
// An index belongs to a single render, including its nested calls. The only
// writes to host variables are the three builtins invalidated at dispatch.
use rustc_hash::FxHashMap;

use super::lexer::{self, Token};
use super::state::State;
use crate::error::Result;
use crate::jsimpl::json::{self, Item, Prop};
use crate::jsimpl::{self, JsStr, JsString};

const MAX_TABLES: usize = 8;
const MAX_BYTES: usize = 768 * 1024;
const MAX_SOURCE: usize = 128 * 1024;

#[derive(Default)]
pub(super) struct Lookups {
	tables: FxHashMap<JsString, Table>,
	bytes: usize,
}

enum Table {
	Seen,
	Skip,
	Ready(Index),
}

struct Index {
	source_len: usize,
	weight: usize,
	data: Data,
}

enum Data {
	Array(Vec<Value>),
	Dict(FxHashMap<JsString, Value>),
}

enum Value {
	Text(JsString),
	Composite(JsString),
}

impl Value {
	fn from_item(item: Item<'_>, left: &mut usize) -> Option<Self> {
		let value = match item {
			Item::Array(s) | Item::Object(s) => Self::Composite(s.to_owned()),
			Item::Str(s) => Self::Text(s.into_owned()),
			other => {
				let mut s = JsString::new();
				Prop::Value(other).push_display(&mut s);
				Self::Text(s)
			}
		};
		let (Self::Text(s) | Self::Composite(s)) = &value;
		*left = left.checked_sub(s.len() + 32)?;
		Some(value)
	}

	fn write(&self, out: &mut JsString) {
		match self {
			Self::Text(s) => out.push_str(s),
			// Normalize nested JSON only if the caller actually selects it.
			Self::Composite(s) => Item::parse(s).expect("validated value").push_json(out),
		}
	}
}

impl Index {
	fn build(s: &JsStr, limit: usize) -> Option<Self> {
		// These would change where the outer tag's arguments split. Keep the
		// generic evaluator for section-sign arrays, malformed JSON and scalars.
		if s.len() > MAX_SOURCE || s.len() > limit || s.contains("::") {
			return None;
		}
		let mut left = limit;
		let data = match s.trim_start().as_bytes().first()? {
			b'[' => {
				let items = json::parse(s)?;
				if items.len() > left / 32 {
					return None;
				}
				let mut values = Vec::with_capacity(items.len());
				for item in items {
					values.push(Value::from_item(item, &mut left)?);
				}
				Data::Array(values)
			}
			b'{' => {
				let mut values = FxHashMap::default();
				json::visit_object(s, |name, item| {
					left = left.checked_sub(name.len() + 48)?;
					values.insert(name.into_owned(), Value::from_item(item, &mut left)?);
					Some(())
				})?;
				Data::Dict(values)
			}
			_ => return None,
		};
		Some(Self { source_len: s.len(), weight: limit - left, data })
	}
}

impl Lookups {
	pub(super) fn invalidate(&mut self, key: &JsStr) {
		if let Some(Table::Ready(index)) = self.tables.remove(key) {
			self.bytes -= index.weight;
		}
	}
}

fn literal<'a>(src: &'a JsStr, cursor: &mut u32) -> Option<&'a JsStr> {
	let Token::Text { start, end } = lexer::next(src.as_bytes(), cursor)? else {
		return None;
	};
	let Token::Close = lexer::next(src.as_bytes(), cursor)? else { return None };
	Some(&src[start as usize..end as usize])
}

// Only consume a complete {{arrayelement::{{getvar::name}}::n}} (or the
// corresponding length / dictionary lookup). The lexer handles legacy markers,
// nested sources, adjacent braces, and WTF-8 exactly as the normal path does.
pub(super) fn try_lookup(
	state: &mut State<'_>,
	src: &JsStr,
	cursor: &mut u32,
	op: &[u8],
) -> Result<bool> {
	let mut end = *cursor;
	if lexer::next(src.as_bytes(), &mut end) != Some(Token::Open) {
		return Ok(false);
	}
	let Some(key) = literal(src, &mut end).and_then(|s| s.strip_prefix("getvar::"))
	else {
		return Ok(false);
	};
	if key.len() > 256 || key.contains("::") {
		return Ok(false);
	}
	let at = if op == b"arraylength::" {
		if lexer::next(src.as_bytes(), &mut end) != Some(Token::Close) {
			return Ok(false);
		}
		JsStr::from_str("")
	} else {
		let Some(at) = literal(src, &mut end).and_then(|s| s.strip_prefix("::")) else {
			return Ok(false);
		};
		if at.contains("::") {
			return Ok(false);
		}
		at
	};
	let available = state.alloc_left();
	let cache = &mut state.indexed;
	let count = cache.tables.len();
	let Some(table) = cache.tables.get_mut(key) else {
		// Single reads should pay just the original lookup cost. In particular
		// arraylength can count elements without allocating a Vec of them.
		if count < MAX_TABLES {
			cache.tables.insert(key.to_owned(), Table::Seen);
		}
		return Ok(false);
	};
	if matches!(table, Table::Seen) {
		let result = state
			.ctx
			.get_chat_var(key)
			.and_then(|s| Index::build(s, (MAX_BYTES - cache.bytes).min(available)));
		if let Some(index) = &result {
			cache.bytes += index.weight;
		}
		*table = result.map_or(Table::Skip, Table::Ready);
	}
	let Table::Ready(index) = table else { return Ok(false) };
	let out = &mut state.tmp;
	out.clear();
	match (&index.data, op) {
		(Data::Array(array), b"arrayelement::") => {
			if let Some(i) = jsimpl::rel_index(jsimpl::to_number(at), array.len()) {
				array[i].write(out);
			} else {
				out.push_str("null");
			}
		}
		(Data::Array(array), b"arraylength::") => {
			jsimpl::push_number(out, array.len() as f64)
		}
		(Data::Dict(dict), b"dictelement::") => match dict.get(at) {
			Some(value) => value.write(out),
			None => json::inherited(at).unwrap_or(Prop::Undefined).push_display(out),
		},
		_ => return Ok(false),
	}
	// A fused access must not allow a template to escape the original
	// allocation budget. Charge even bytes we avoided copying.
	let charge = index.source_len + out.len();
	state.buf.push(out);
	state.spend(charge)?;
	*cursor = end;
	Ok(true)
}
