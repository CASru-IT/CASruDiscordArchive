CREATE TRIGGER vector_visibility_changed AFTER UPDATE OF ready OR DELETE ON vector_units FOR EACH ROW EXECUTE FUNCTION notify_archive_changes();
--> statement-breakpoint
CREATE TRIGGER model_settings_changed AFTER UPDATE ON model_settings FOR EACH ROW EXECUTE FUNCTION notify_archive_changes();
