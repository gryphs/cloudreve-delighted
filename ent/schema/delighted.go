package schema

import (
	"entgo.io/ent"
	"entgo.io/ent/schema/field"
	"entgo.io/ent/schema/index"
	"time"
)

// Activity records operations without request bodies, credentials or URLs.
type Activity struct{ ent.Schema }

func (Activity) Fields() []ent.Field {
	return []ent.Field{
		field.Time("created_at").Default(time.Now), field.Int("actor"), field.String("action"), field.String("ip"), field.Text("agent"), field.Int("target").Default(0), field.Int("status"),
	}
}
func (Activity) Indexes() []ent.Index {
	return []ent.Index{index.Fields("actor", "id"), index.Fields("target", "id")}
}

type AbuseReport struct{ ent.Schema }

func (AbuseReport) Fields() []ent.Field {
	return []ent.Field{
		field.Time("created_at").Default(time.Now), field.Int("actor"), field.String("kind"), field.Int("target"), field.String("reason"), field.Text("detail"), field.Bool("resolved").Default(false),
	}
}

type Purchase struct{ ent.Schema }

func (Purchase) Fields() []ent.Field {
	return []ent.Field{
		field.Time("created_at").Default(time.Now), field.Int("buyer"), field.Int("link"), field.Int64("cost"),
	}
}
func (Purchase) Indexes() []ent.Index { return []ent.Index{index.Fields("buyer", "link").Unique()} }
