package schema

import (
	"entgo.io/ent"
	"entgo.io/ent/schema/edge"
	"entgo.io/ent/schema/field"
	"entgo.io/ent/schema/index"
)

// WorkspaceEntry belongs to an account, independently of public file metadata.
// Unix microseconds keep keyset pagination consistent across SQL dialects.
// Zero means the user has not starred/opened the item (or cleared that mark).
type WorkspaceEntry struct{ ent.Schema }

func (WorkspaceEntry) Fields() []ent.Field {
	return []ent.Field{
		field.Int("user_id"),
		field.Int("file_id"),
		field.Int64("starred_at").Default(0).StructTag(`json:"-"`),
		field.Int64("opened_at").Default(0).StructTag(`json:"-"`),
	}
}

func (WorkspaceEntry) Edges() []ent.Edge {
	return []ent.Edge{
		edge.From("user", User.Type).Ref("workspace_entries").Field("user_id").Required().Unique(),
		edge.From("file", File.Type).Ref("workspace_entries").Field("file_id").Required().Unique(),
	}
}

func (WorkspaceEntry) Indexes() []ent.Index {
	return []ent.Index{
		index.Fields("user_id", "file_id").Unique(),
		index.Fields("user_id", "starred_at", "file_id"),
		index.Fields("user_id", "opened_at", "file_id"),
		index.Fields("file_id"),
	}
}
