//! Writes a ZIP without seeking: sizes follow each entry, and every record uses its ZIP64 form
//! because the final sizes are unknown when an entry starts.

use flate2::{Compression, Crc, write::DeflateEncoder};
use std::io::{self, ErrorKind, Write};

const VERSION: u16 = 45;
/// Sizes in a trailing descriptor (bit 3) and UTF-8 names (bit 11).
const FLAGS: u16 = 0x0808;
const DEFLATE: u16 = 8;
const IN_ZIP64: u32 = u32::MAX;
/// 1980-01-01, the earliest representable date. The JSON files carry the real times.
const DATE: u16 = 0x0021;

struct Counted<W> {
    inner: W,
    written: u64,
}

impl<W: Write> Write for Counted<W> {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        let size = self.inner.write(bytes)?;
        self.written += size as u64;
        Ok(size)
    }
    fn flush(&mut self) -> io::Result<()> {
        self.inner.flush()
    }
}

struct Open<W: Write> {
    name: Vec<u8>,
    offset: u64,
    crc: Crc,
    size: u64,
    start: u64,
    encoder: DeflateEncoder<Counted<W>>,
}

enum State<W: Write> {
    Idle(Counted<W>),
    Entry(Open<W>),
    /// Only observable after a failed step.
    Broken,
}

pub struct Archive<W: Write> {
    state: State<W>,
    directory: Vec<u8>,
    entries: u64,
}

fn misplaced() -> io::Error {
    io::Error::new(ErrorKind::InvalidData, "frame is out of order")
}

fn record(fields: &[&[u8]]) -> Vec<u8> {
    fields.concat()
}

impl<W: Write> Archive<W> {
    pub fn new(inner: W) -> Self {
        Self {
            state: State::Idle(Counted { inner, written: 0 }),
            directory: Vec::new(),
            entries: 0,
        }
    }

    fn take(&mut self) -> State<W> {
        std::mem::replace(&mut self.state, State::Broken)
    }

    pub fn start(&mut self, name: &[u8]) -> io::Result<()> {
        let State::Idle(mut output) = self.take() else {
            return Err(misplaced());
        };
        let length = u16::try_from(name.len()).map_err(|_| misplaced())?;
        let offset = output.written;
        output.write_all(&record(&[
            b"PK\x03\x04",
            &VERSION.to_le_bytes(),
            &FLAGS.to_le_bytes(),
            &DEFLATE.to_le_bytes(),
            &0u16.to_le_bytes(),
            &DATE.to_le_bytes(),
            &0u32.to_le_bytes(),
            &IN_ZIP64.to_le_bytes(),
            &IN_ZIP64.to_le_bytes(),
            &length.to_le_bytes(),
            &20u16.to_le_bytes(),
            name,
            &1u16.to_le_bytes(),
            &16u16.to_le_bytes(),
            &[0; 16],
        ]))?;
        self.state = State::Entry(Open {
            name: name.to_vec(),
            offset,
            crc: Crc::new(),
            size: 0,
            start: output.written,
            encoder: DeflateEncoder::new(output, Compression::fast()),
        });
        Ok(())
    }

    pub fn write(&mut self, bytes: &[u8]) -> io::Result<()> {
        let State::Entry(entry) = &mut self.state else {
            return Err(misplaced());
        };
        entry.crc.update(bytes);
        entry.size += bytes.len() as u64;
        entry.encoder.write_all(bytes)
    }

    pub fn end(&mut self) -> io::Result<()> {
        let State::Entry(entry) = self.take() else {
            return Err(misplaced());
        };
        let mut output = entry.encoder.finish()?;
        let crc = entry.crc.sum().to_le_bytes();
        let size = entry.size.to_le_bytes();
        let compressed = (output.written - entry.start).to_le_bytes();
        output.write_all(&record(&[b"PK\x07\x08", &crc, &compressed, &size]))?;
        // The length was validated when the entry started.
        let length = entry.name.len() as u16;
        self.directory.extend(record(&[
            b"PK\x01\x02",
            &VERSION.to_le_bytes(),
            &VERSION.to_le_bytes(),
            &FLAGS.to_le_bytes(),
            &DEFLATE.to_le_bytes(),
            &0u16.to_le_bytes(),
            &DATE.to_le_bytes(),
            &crc,
            &IN_ZIP64.to_le_bytes(),
            &IN_ZIP64.to_le_bytes(),
            &length.to_le_bytes(),
            &28u16.to_le_bytes(),
            // No comment, first disk, no attributes.
            &[0; 10],
            &IN_ZIP64.to_le_bytes(),
            &entry.name,
            &1u16.to_le_bytes(),
            &24u16.to_le_bytes(),
            &size,
            &compressed,
            &entry.offset.to_le_bytes(),
        ]));
        self.entries += 1;
        self.state = State::Idle(output);
        Ok(())
    }

    pub fn finish(mut self) -> io::Result<()> {
        let State::Idle(mut output) = self.take() else {
            return Err(misplaced());
        };
        let start = output.written;
        output.write_all(&self.directory)?;
        let end = output.written;
        let entries = self.entries.to_le_bytes();
        output.write_all(&record(&[
            b"PK\x06\x06",
            &44u64.to_le_bytes(),
            &VERSION.to_le_bytes(),
            &VERSION.to_le_bytes(),
            &[0; 8],
            &entries,
            &entries,
            &(end - start).to_le_bytes(),
            &start.to_le_bytes(),
            b"PK\x06\x07",
            &0u32.to_le_bytes(),
            &end.to_le_bytes(),
            &1u32.to_le_bytes(),
            b"PK\x05\x06",
            &[0; 4],
            &u16::MAX.to_le_bytes(),
            &u16::MAX.to_le_bytes(),
            &u32::MAX.to_le_bytes(),
            &u32::MAX.to_le_bytes(),
            &0u16.to_le_bytes(),
        ]))?;
        output.flush()
    }
}
