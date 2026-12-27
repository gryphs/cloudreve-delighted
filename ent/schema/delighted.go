package schema

import (
	"time"

	"entgo.io/ent"
	"entgo.io/ent/schema/field"
	"entgo.io/ent/schema/index"
)

// Activity records operations without request bodies, credentials or URLs.
type Activity struct{ ent.Schema }

func (Activity) Fields() []ent.Field {
	return []ent.Field{
		field.Time("created_at").Default(time.Now),
		field.Int("actor"),
		field.String("action"),
		field.String("ip"),
		field.Text("agent"),
		field.Int("target").Default(0),
		field.Int("status"),
		field.String("correlation_id").Default(""),
	}
}

func (Activity) Indexes() []ent.Index {
	return []ent.Index{index.Fields("actor", "id"), index.Fields("target", "id")}
}

type AbuseReport struct{ ent.Schema }

func (AbuseReport) Fields() []ent.Field {
	return []ent.Field{
		field.Time("created_at").Default(time.Now),
		field.Int("actor"),
		field.String("kind"),
		field.Int("target"),
		field.String("reason"),
		field.Text("detail"),
		field.Bool("resolved").Default(false),
		field.Int("resolved_by").Optional(),
		field.Time("resolved_at").Optional().Nillable(),
	}
}

func (AbuseReport) Indexes() []ent.Index {
	return []ent.Index{index.Fields("resolved", "id")}
}

// Purchase grants access to one link. A pending checkout is never a grant.
// A guest has a browser-bound ticket instead of a user ID. Both keys are
// nullable so unrelated visitors do not share the same anonymous buyer.
type Purchase struct{ ent.Schema }

func (Purchase) Fields() []ent.Field {
	return []ent.Field{
		field.Time("created_at").Default(time.Now),
		field.Int("buyer").Optional(),
		field.Int("link"),
		field.Int64("cost"),
		field.Int("seller_percent").Min(0).Max(100).Default(100),
		field.Bool("paid").Default(true),
		field.String("ticket_hash").Optional().Sensitive(),
		field.String("session_id").Optional().Unique().Sensitive(),
		field.Int("seller").Optional(),
		field.Int64("amount").Optional(),
		field.String("currency").Optional(),
	}
}

func (Purchase) Indexes() []ent.Index {
	return []ent.Index{
		index.Fields("buyer", "link").Unique(),
		index.Fields("ticket_hash", "link").Unique(),
	}
}
