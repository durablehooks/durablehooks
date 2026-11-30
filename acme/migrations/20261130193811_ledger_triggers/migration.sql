-- Written by hand (`drizzle-kit generate --custom`): Drizzle does not model
-- triggers. D1 holds no transaction, so what must happen with a write
-- happens in it, as a trigger, which SQLite runs inside the statement.
--
-- An arrival kept, or a repeat of one counted, advances its event in the
-- same statement: its revision counted up, so no check that read the event
-- before it is saved over it; due a check at once, sorted among what is
-- due by the arrival's time (a repeat's, by the first arrival's: the row
-- keeps it); and opened again if it had come out right. One that came out
-- wrong stays wrong.
CREATE TRIGGER `arrivals_advance_on_insert` AFTER INSERT ON `arrivals`
BEGIN
	UPDATE `events` SET
		`revision` = `revision` + 1,
		`next_check_at` = CASE `verdict`
			WHEN 'open' THEN min(`next_check_at`, NEW.`arrived_at`)
			WHEN 'right' THEN NEW.`arrived_at`
			ELSE `next_check_at` END,
		`verdict` = CASE `verdict` WHEN 'right' THEN 'open' ELSE `verdict` END
	WHERE `id` = NEW.`event_id`;
END;
--> statement-breakpoint
CREATE TRIGGER `arrivals_advance_on_repeat` AFTER UPDATE OF `repeats` ON `arrivals`
BEGIN
	UPDATE `events` SET
		`revision` = `revision` + 1,
		`next_check_at` = CASE `verdict`
			WHEN 'open' THEN min(`next_check_at`, NEW.`arrived_at`)
			WHEN 'right' THEN NEW.`arrived_at`
			ELSE `next_check_at` END,
		`verdict` = CASE `verdict` WHEN 'right' THEN 'open' ELSE `verdict` END
	WHERE `id` = NEW.`event_id`;
END;
--> statement-breakpoint
-- An event deleted (pruned, or forgotten) takes its arrivals with it, in
-- the same statement: none is ever left behind that nothing would delete.
CREATE TRIGGER `events_take_arrivals` AFTER DELETE ON `events`
BEGIN
	DELETE FROM `arrivals` WHERE `event_id` = OLD.`id`;
END;
