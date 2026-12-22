//! Turns framed entries on stdin into a ZIP64 stream on stdout.
//!
//! Each frame is a kind byte, a little-endian u32 length and that many bytes. Output blocks when
//! the reader is slow, which stops this process from reading more input.

mod archive;

use archive::Archive;
use std::io::{self, BufWriter, ErrorKind, Read, Write};
use std::process::ExitCode;

const NAME: u8 = 1;
const DATA: u8 = 2;
const END: u8 = 3;
const FINISH: u8 = 4;
const MAX_FRAME: usize = 1024 * 1024;

fn invalid(message: &'static str) -> io::Error {
    io::Error::new(ErrorKind::InvalidData, message)
}

/// Input that stops before the finish frame is an error, so a partial archive never looks complete.
fn run(mut input: impl Read, output: impl Write) -> io::Result<()> {
    let mut archive = Archive::new(output);
    let mut payload = Vec::new();
    loop {
        let mut header = [0; 5];
        input.read_exact(&mut header)?;
        let [kind, length @ ..] = header;
        let length = u32::from_le_bytes(length) as usize;
        if length > MAX_FRAME {
            return Err(invalid("frame is too large"));
        }
        payload.resize(length, 0);
        input.read_exact(&mut payload)?;
        match kind {
            NAME => archive.start(&payload)?,
            DATA => archive.write(&payload)?,
            END => archive.end()?,
            FINISH => return archive.finish(),
            _ => return Err(invalid("unknown frame")),
        }
    }
}

fn main() -> ExitCode {
    let output = BufWriter::with_capacity(64 * 1024, io::stdout().lock());
    // The parent reports the failure. Entry names and contents must not reach any log.
    match run(io::stdin().lock(), output) {
        Ok(()) => ExitCode::SUCCESS,
        Err(_) => ExitCode::FAILURE,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame(kind: u8, payload: &[u8]) -> Vec<u8> {
        let mut bytes = vec![kind];
        bytes.extend((payload.len() as u32).to_le_bytes());
        bytes.extend(payload);
        bytes
    }

    #[test]
    fn rejects_input_that_stops_before_the_finish_frame() {
        let mut input = [frame(NAME, b"a"), frame(DATA, b"body"), frame(END, b"")].concat();
        let mut partial = Vec::new();
        assert!(run(input.as_slice(), &mut partial).is_err());
        assert!(!partial.windows(4).any(|bytes| bytes == b"PK\x05\x06"));

        input.extend(frame(FINISH, b""));
        let mut complete = Vec::new();
        assert!(run(input.as_slice(), &mut complete).is_ok());
        assert!(complete.windows(4).any(|bytes| bytes == b"PK\x05\x06"));
    }

    #[test]
    fn rejects_frames_out_of_order() {
        for frames in [
            vec![frame(DATA, b"x")],
            vec![frame(END, b"")],
            vec![frame(NAME, b"a"), frame(NAME, b"b")],
            vec![frame(NAME, b"a"), frame(FINISH, b"")],
            vec![frame(9, b"")],
        ] {
            assert!(run(frames.concat().as_slice(), io::sink()).is_err());
        }
    }
}
