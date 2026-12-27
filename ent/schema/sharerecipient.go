package schema

import (
	"entgo.io/ent"
	"entgo.io/ent/dialect"
	"entgo.io/ent/schema/edge"
	"entgo.io/ent/schema/field"
	"entgo.io/ent/schema/index"
)

// ShareRecipient is a lookup index for explicit View grants. Share props and
// file permissions remain the authority for access to each candidate.
type ShareRecipient struct{ ent.Schema }

func (ShareRecipient) Fields() []ent.Field {
	return []ent.Field{
		field.Int("share_id"),
		// ACL keys are case-sensitive, even on a case-insensitive MySQL site.
		field.Bytes("recipient").MaxLen(100).SchemaType(map[string]string{
			dialect.MySQL: "varbinary(100)",
		}).StructTag(`json:"-"`),
	}
}

func (ShareRecipient) Edges() []ent.Edge {
	return []ent.Edge{
		edge.From("share", Share.Type).Ref("recipients").Field("share_id").Required().Unique(),
	}
}

func (ShareRecipient) Indexes() []ent.Index {
	return []ent.Index{
		index.Fields("recipient", "share_id").Unique(),
		index.Fields("share_id"),
	}
}
