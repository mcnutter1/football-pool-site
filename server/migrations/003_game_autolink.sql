-- TBD games can auto-link to the live feed once the matchup is published (e.g. the Super Bowl).
ALTER TABLE games ADD COLUMN autolink TEXT;
