package serializer

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/gob"
	"fmt"
)

// Response 基础序列化器
type Response struct {
	Code            int         `json:"code"`
	Data            interface{} `json:"data,omitempty"`
	AggregatedError interface{} `json:"aggregated_error,omitempty"`
	Msg             string      `json:"msg"`
	Error           string      `json:"error,omitempty"`
	CorrelationID   string      `json:"correlation_id,omitempty"`
}

// NewResponseWithGobData 返回Data字段使用gob编码的Response
func NewResponseWithGobData(c context.Context, data interface{}) Response {
	var w bytes.Buffer
	encoder := gob.NewEncoder(&w)
	if err := encoder.Encode(data); err != nil {
		return ErrWithDetails(c, CodeInternalSetting, "Failed to encode response content", err)
	}

	return Response{Data: w.Bytes()}
}

// DecodeGobData decodes a node response either before or after a JSON round trip.
func (r *Response) DecodeGobData(target any) error {
	var raw []byte
	switch data := r.Data.(type) {
	case []byte:
		raw = data
	case string:
		var err error
		raw, err = base64.StdEncoding.DecodeString(data)
		if err != nil {
			return fmt.Errorf("invalid base64 in node response: %w", err)
		}
	default:
		return fmt.Errorf("unexpected node response type %T", data)
	}
	if err := gob.NewDecoder(bytes.NewReader(raw)).Decode(target); err != nil {
		return fmt.Errorf("invalid node response: %w", err)
	}
	return nil
}
