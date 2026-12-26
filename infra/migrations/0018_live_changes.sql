-- Tells open screens that something they show has changed. Delivery waits for the commit,
-- and repeats within one transaction are merged.
CREATE FUNCTION notify_archive_changes() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('archive_changes', '');
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE TRIGGER guilds_changed AFTER INSERT OR UPDATE OR DELETE ON "guilds" FOR EACH ROW EXECUTE FUNCTION notify_archive_changes();
--> statement-breakpoint
CREATE TRIGGER channels_changed AFTER INSERT OR UPDATE OR DELETE ON "channels" FOR EACH ROW EXECUTE FUNCTION notify_archive_changes();
--> statement-breakpoint
CREATE TRIGGER messages_changed AFTER INSERT OR UPDATE OR DELETE ON "messages" FOR EACH ROW EXECUTE FUNCTION notify_archive_changes();
--> statement-breakpoint
CREATE TRIGGER message_revisions_changed AFTER INSERT OR UPDATE OR DELETE ON "message_revisions" FOR EACH ROW EXECUTE FUNCTION notify_archive_changes();
--> statement-breakpoint
CREATE TRIGGER attachments_changed AFTER INSERT OR UPDATE OR DELETE ON "attachments" FOR EACH ROW EXECUTE FUNCTION notify_archive_changes();
--> statement-breakpoint
CREATE TRIGGER message_reactions_changed AFTER INSERT OR UPDATE OR DELETE ON "message_reactions" FOR EACH ROW EXECUTE FUNCTION notify_archive_changes();
--> statement-breakpoint
CREATE TRIGGER reaction_events_changed AFTER INSERT OR UPDATE OR DELETE ON "reaction_events" FOR EACH ROW EXECUTE FUNCTION notify_archive_changes();
--> statement-breakpoint
CREATE TRIGGER reaction_users_changed AFTER INSERT OR UPDATE OR DELETE ON "reaction_users" FOR EACH ROW EXECUTE FUNCTION notify_archive_changes();
--> statement-breakpoint
CREATE TRIGGER custom_emojis_changed AFTER INSERT OR UPDATE OR DELETE ON "custom_emojis" FOR EACH ROW EXECUTE FUNCTION notify_archive_changes();
