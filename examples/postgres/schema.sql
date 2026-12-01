CREATE TABLE public.tasks (
  id text PRIMARY KEY,
  title text NOT NULL,
  done boolean NOT NULL DEFAULT false,
  priority integer NOT NULL DEFAULT 0
);
CREATE FUNCTION public.tasks_notify() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('tasks_changed', '');
  RETURN NULL;
END;
$$;
CREATE TRIGGER tasks_changed AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE
ON public.tasks FOR EACH STATEMENT EXECUTE FUNCTION public.tasks_notify();
INSERT INTO public.tasks (id, title, priority)
VALUES ('first', 'Inspect the publication', 10), ('second', 'Edit a row with psql', 5);
