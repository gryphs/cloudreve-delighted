package schema

import (
	"entgo.io/ent"
	"entgo.io/ent/schema/edge"
	"entgo.io/ent/schema/field"
	"entgo.io/ent/schema/index"
)

// FileComment stores a topic or one direct reply. The zero share scope is
// private. An old link's ID must survive revocation: clearing a share foreign
// key would turn a shared topic into a private one.
type FileComment struct{ ent.Schema }

func (FileComment) Fields() []ent.Field {
	return []ent.Field{
		field.Int("file_id").Immutable(),
		field.Int("author_id").Optional().Immutable(),
		field.Int("share_id").Default(0).Immutable(),
		field.Int("parent_id").Default(0).Immutable(),
		field.Text("body").Sensitive(),
		field.Bool("resolved").Default(false),
		field.Bool("deleted").Default(false),
		field.Int("reply_count").Default(0),
		field.Int64("revision").Default(1),
		// Preserve the same cursor precision across all supported dialects.
		field.Int64("created_at").Immutable(),
		field.Int64("updated_at"),
	}
}

func (FileComment) Edges() []ent.Edge {
	return []ent.Edge{
		edge.From("file", File.Type).Ref("comments").Field("file_id").Required().Unique().Immutable(),
		edge.From("author", User.Type).Ref("comments").Field("author_id").Unique().Immutable(),
	}
}

func (FileComment) Indexes() []ent.Index {
	return []ent.Index{
		index.Fields("file_id", "parent_id", "created_at", "id"),
		index.Fields("file_id", "parent_id", "resolved", "created_at", "id"),
		index.Fields("file_id", "share_id", "parent_id", "created_at", "id"),
		index.Fields("file_id", "share_id", "parent_id", "resolved", "created_at", "id"),
		index.Fields("author_id"),
	}
}
