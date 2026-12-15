CREATE TABLE public.tasks (
  id text PRIMARY KEY,
  title text NOT NULL,
  done boolean NOT NULL DEFAULT false,
  priority integer NOT NULL DEFAULT 0
);
INSERT INTO public.tasks (id, title, priority)
VALUES ('first', 'Inspect the publication', 10), ('second', 'Edit a row with psql', 5);
