package fs

// ChunkCount counts an empty file as one empty chunk, matching the uploader.
// Subtract before dividing to avoid overflowing large file sizes.
func (s *UploadSession) ChunkCount() int64 {
	if s == nil || s.Props == nil || s.Props.Size < 0 || s.ChunkSize < 0 {
		return 0
	}
	if s.ChunkSize == 0 || s.Props.Size == 0 {
		return 1
	}
	return (s.Props.Size-1)/s.ChunkSize + 1
}

// ChunkRange validates the index before multiplying, including for relayed
// (unpartitioned) uploads whose policy can have a nonzero chunk size.
func (s *UploadSession) ChunkRange(index int) (offset, length int64, ok bool) {
	if index < 0 || int64(index) >= s.ChunkCount() {
		return 0, 0, false
	}
	offset = int64(index) * s.ChunkSize
	length = s.Props.Size - offset
	if s.ChunkSize != 0 {
		length = min(length, s.ChunkSize)
	}
	return offset, length, true
}
