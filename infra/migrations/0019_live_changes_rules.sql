CREATE TRIGGER scope_rules_changed AFTER INSERT OR UPDATE OR DELETE ON "scope_rules" FOR EACH ROW EXECUTE FUNCTION notify_archive_changes();
