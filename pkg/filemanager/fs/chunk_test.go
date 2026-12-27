package fs

import (
	"math"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestChunkRange(t *testing.T) {
	for _, tt := range []struct {
		name               string
		size, chunk, count int64
		index              int
		offset, length     int64
		valid              bool
	}{
		{"empty", 0, 0, 1, 0, 0, 0, true},
		{"empty extra chunk", 0, 16, 1, 1, 0, 0, false},
		{"unpartitioned", 30, 0, 1, 0, 0, 30, true},
		{"unpartitioned extra chunk", 30, 0, 1, 1, 0, 0, false},
		{"exact", 30, 10, 3, 2, 20, 10, true},
		{"partial", 31, 10, 4, 3, 30, 1, true},
		{"past end", 30, 10, 3, 3, 0, 0, false},
		{"negative", 30, 10, 3, -1, 0, 0, false},
		{"negative size", -1, 10, 0, 0, 0, 0, false},
		{"negative chunk", 15, -1, 0, 0, 0, 0, false},
		{"overflow index", 32, 16, 2, math.MaxInt, 0, 0, false},
		{"large sizes", math.MaxInt64, math.MaxInt64 - 1, 2, 1, math.MaxInt64 - 1, 1, true},
	} {
		t.Run(tt.name, func(t *testing.T) {
			session := &UploadSession{Props: &UploadProps{Size: tt.size}, ChunkSize: tt.chunk}
			require.Equal(t, tt.count, session.ChunkCount())
			offset, length, ok := session.ChunkRange(tt.index)
			require.Equal(t, tt.valid, ok)
			require.Equal(t, tt.offset, offset)
			require.Equal(t, tt.length, length)
		})
	}
	var session *UploadSession
	require.Zero(t, session.ChunkCount())
	require.Zero(t, (&UploadSession{}).ChunkCount())
}
