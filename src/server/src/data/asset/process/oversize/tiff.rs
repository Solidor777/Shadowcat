//! This module checks the structure of a TIFF that is over the decode bound.

use std::fs::File;
use std::io::{BufReader, Cursor, Read, Seek, SeekFrom};
use std::path::Path;

/// Tag of the byte offsets of the strips of an image (TIFF 6.0, "StripOffsets").
const STRIP_OFFSETS: u16 = 273;
/// Tag of the byte counts of the strips of an image (TIFF 6.0, "StripByteCounts").
const STRIP_BYTE_COUNTS: u16 = 279;
/// Tag of the byte offsets of the tiles of an image (TIFF 6.0, section 15, "TileOffsets").
const TILE_OFFSETS: u16 = 324;
/// Tag of the byte counts of the tiles of an image (TIFF 6.0, section 15, "TileByteCounts").
const TILE_BYTE_COUNTS: u16 = 325;
/// Field type code of a 16-bit unsigned integer (TIFF 6.0, section 2, "SHORT").
const SHORT: u16 = 3;
/// Field type code of a 32-bit unsigned integer (TIFF 6.0, section 2, "LONG").
const LONG: u16 = 4;

/// The byte order of a TIFF, set by its first two bytes.
#[derive(Clone, Copy)]
struct Order {
    /// Whether multi-byte values are most significant byte first (`MM`).
    big: bool,
}

impl Order {
    /// The 16-bit value in `bytes`.
    fn u16(self, bytes: [u8; 2]) -> u16 {
        if self.big {
            u16::from_be_bytes(bytes)
        } else {
            u16::from_le_bytes(bytes)
        }
    }

    /// The 32-bit value in `bytes`.
    fn u32(self, bytes: [u8; 4]) -> u32 {
        if self.big {
            u32::from_be_bytes(bytes)
        } else {
            u32::from_le_bytes(bytes)
        }
    }
}

/// A list of numbers a directory entry points at: the offsets or byte counts of the strips or tiles.
struct List {
    /// Field type code, 3 (SHORT) or 4 (LONG).
    kind: u16,
    /// How many numbers the list holds.
    count: u64,
    /// The four bytes of the entry's value field: the numbers themselves when they fit, otherwise
    /// the offset of the list.
    value: [u8; 4],
}

impl List {
    /// Bytes one number takes.
    fn width(&self) -> Result<u64, String> {
        match self.kind {
            SHORT => Ok(2),
            LONG => Ok(4),
            _ => Err("a strip or tile list is of a type that is not allowed".to_string()),
        }
    }

    /// Opens the numbers of the list, reading them from their own handle on the file at `path`.
    fn open(&self, path: &Path, order: Order) -> Result<Numbers, String> {
        let width = self.width()?;
        let read: Box<dyn Read> = if self.count * width <= 4 {
            Box::new(Cursor::new(self.value.to_vec()))
        } else {
            let mut file = File::open(path).map_err(|e| e.to_string())?;
            file.seek(SeekFrom::Start(u64::from(order.u32(self.value))))
                .map_err(|e| e.to_string())?;
            Box::new(BufReader::new(file))
        };
        Ok(Numbers {
            read,
            order,
            width,
            left: self.count,
        })
    }
}

/// The numbers of a `List`, read one at a time.
struct Numbers {
    /// Where the numbers are read from.
    read: Box<dyn Read>,
    /// Byte order of the file.
    order: Order,
    /// Bytes one number takes, 2 or 4.
    width: u64,
    /// Numbers not yet read.
    left: u64,
}

impl Numbers {
    /// The next number, or `None` after the last.
    fn next(&mut self) -> Result<Option<u64>, String> {
        if self.left == 0 {
            return Ok(None);
        }
        self.left -= 1;
        let mut bytes = [0u8; 4];
        let end = self.width as usize;
        self.read
            .read_exact(&mut bytes[..end])
            .map_err(|_| "the file ends inside a strip or tile list".to_string())?;
        Ok(Some(if self.width == 2 {
            u64::from(self.order.u16([bytes[0], bytes[1]]))
        } else {
            u64::from(self.order.u32(bytes))
        }))
    }
}

/// Bytes one value of field type `kind` takes (TIFF 6.0, section 2), or `None` for a type this
/// check does not know, whose size it cannot state.
fn type_width(kind: u16) -> Option<u64> {
    match kind {
        1 | 2 | 6 | 7 => Some(1),
        3 | 8 => Some(2),
        4 | 9 | 11 | 13 => Some(4),
        5 | 10 | 12 => Some(8),
        _ => None,
    }
}

/// Checks the first image of the TIFF at `path` (TIFF 6.0): the header must read, its directory and
/// everything the directory points at must lie inside the file, and every strip or tile must lie
/// inside the file. Other images in the file are not read.
pub(super) fn check(path: &Path) -> Result<(), String> {
    let file = File::open(path).map_err(|e| e.to_string())?;
    let len = file.metadata().map_err(|e| e.to_string())?.len();
    let mut file = BufReader::new(file);
    let mut header = [0u8; 8];
    file.read_exact(&mut header)
        .map_err(|_| "the file ends inside its header".to_string())?;
    let order = match &header[..2] {
        b"II" => Order { big: false },
        b"MM" => Order { big: true },
        _ => return Err("the byte order mark is wrong".to_string()),
    };
    if order.u16([header[2], header[3]]) != 42 {
        return Err("the TIFF version number is wrong".to_string());
    }
    let directory = u64::from(order.u32([header[4], header[5], header[6], header[7]]));
    if directory < 8 || directory + 2 > len {
        return Err("the first directory is outside the file".to_string());
    }
    file.seek(SeekFrom::Start(directory))
        .map_err(|e| e.to_string())?;
    let mut count = [0u8; 2];
    file.read_exact(&mut count)
        .map_err(|_| "the file ends inside its directory".to_string())?;
    let entries = u64::from(order.u16(count));
    if directory + 2 + entries * 12 + 4 > len {
        return Err("the directory reaches past the end of the file".to_string());
    }
    let mut offsets = None;
    let mut counts = None;
    for _ in 0..entries {
        let mut entry = [0u8; 12];
        file.read_exact(&mut entry)
            .map_err(|_| "the file ends inside its directory".to_string())?;
        let tag = order.u16([entry[0], entry[1]]);
        let kind = order.u16([entry[2], entry[3]]);
        let count = u64::from(order.u32([entry[4], entry[5], entry[6], entry[7]]));
        let value = [entry[8], entry[9], entry[10], entry[11]];
        if let Some(width) = type_width(kind) {
            let size = width * count;
            if size > 4 && u64::from(order.u32(value)) + size > len {
                return Err("a directory entry points past the end of the file".to_string());
            }
        }
        let list = List { kind, count, value };
        match tag {
            STRIP_OFFSETS | TILE_OFFSETS => offsets = Some(list),
            STRIP_BYTE_COUNTS | TILE_BYTE_COUNTS => counts = Some(list),
            _ => {}
        }
    }
    let offsets = offsets.ok_or("the image has no strip or tile offsets")?;
    let mut counts = counts
        .map(|list| {
            if list.count == offsets.count {
                list.open(path, order)
            } else {
                Err("the strip or tile offsets and byte counts differ in number".to_string())
            }
        })
        .transpose()?;
    let mut offsets = offsets.open(path, order)?;
    while let Some(offset) = offsets.next()? {
        let bytes = match counts.as_mut() {
            Some(counts) => counts.next()?.unwrap_or(0),
            None => 0,
        };
        if offset + bytes > len {
            return Err("a strip or tile reaches past the end of the file".to_string());
        }
    }
    Ok(())
}
