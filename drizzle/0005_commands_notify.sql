-- Wakes the execution backend when the API inserts a command (it also polls as a safety net).
CREATE OR REPLACE FUNCTION notify_command_created() RETURNS trigger AS $$
BEGIN
  PERFORM pg_notify('commands_created', NEW.id::text);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER commands_notify
  AFTER INSERT ON "commands"
  FOR EACH ROW EXECUTE FUNCTION notify_command_created();
