package main

import (
	"encoding/binary"
	"io"
)

// copyWatch reads the server's messages on their way to pgconn, which ignores the two that start
// a COPY over the connection. We have no file to send or receive, and without an answer to the
// first the server would wait for data forever.
type copyWatch struct {
	r     io.Reader
	w     io.Writer
	onOut func()

	header [5]byte // type and length of the next message
	have   int
	skip   int // bytes left of the current message's body
}

func (c *copyWatch) Read(p []byte) (int, error) {
	n, err := c.r.Read(p)
	for b := p[:n]; len(b) > 0; {
		if c.skip > 0 {
			k := min(c.skip, len(b))
			c.skip -= k
			b = b[k:]
			continue
		}
		k := copy(c.header[c.have:], b)
		c.have += k
		b = b[k:]
		if c.have < len(c.header) {
			continue
		}
		c.have = 0
		c.skip = int(binary.BigEndian.Uint32(c.header[1:])) - 4
		switch c.header[0] {
		case 'G': // CopyInResponse: answer CopyFail
			const why = "COPY FROM STDIN is not supported here\x00"
			msg := binary.BigEndian.AppendUint32([]byte{'f'}, uint32(4+len(why)))
			if _, werr := c.w.Write(append(msg, why...)); werr != nil {
				return n, werr
			}
		case 'H': // CopyOutResponse
			c.onOut()
		}
	}
	return n, err
}
