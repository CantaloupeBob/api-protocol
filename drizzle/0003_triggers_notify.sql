-- Lets the execution backend react to API edits immediately (it also reconciles periodically as a safety net).
CREATE OR REPLACE FUNCTION notify_trigger_change() RETURNS trigger AS $$
BEGIN
  PERFORM pg_notify('triggers_changed', NEW.id::text);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER triggers_notify
  AFTER INSERT OR UPDATE ON "triggers"
  FOR EACH ROW EXECUTE FUNCTION notify_trigger_change();
