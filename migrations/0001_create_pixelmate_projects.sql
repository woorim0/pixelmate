CREATE TABLE IF NOT EXISTS pixelmate_projects (
  id uuid NOT NULL,
  owner_id text NOT NULL,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  project_data jsonb NOT NULL CHECK (jsonb_typeof(project_data) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, id)
);

CREATE INDEX IF NOT EXISTS pixelmate_projects_owner_updated_idx
  ON pixelmate_projects (owner_id, updated_at DESC);
