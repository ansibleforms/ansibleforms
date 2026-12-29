USE `AnsibleForms`;
CREATE TABLE `runner_hours` (
  -- one row per hour (its start, UTC) and runner or builder : its jobs, minute by minute
  `hour` datetime NOT NULL,
  -- runners or builders ; an empty name for all of them together
  `kind` varchar(10) NOT NULL,
  `runner` varchar(250) NOT NULL,
  -- how many minutes were measured in it, and the jobs that ran in each added up
  `minutes` int(11) NOT NULL,
  `running_sum` double NOT NULL,
  -- the most that ran at once, and when
  `running_highest` int(11) NOT NULL,
  `running_highest_at` datetime NOT NULL,
  -- the most that waited for a slot at once, and the minutes one waited
  `waiting_highest` int(11) NOT NULL,
  `waiting_minutes` int(11) NOT NULL,
  -- the minutes it was not connected ; NULL for one that is not followed (no socket)
  `down_minutes` int(11) DEFAULT NULL,
  -- its slots, as it last said ; NULL without a limit or when not known
  `max_jobs` int(11) DEFAULT NULL,
  -- its last minute : several nodes count the same, the first one's is kept
  `last_at` datetime NOT NULL,
  PRIMARY KEY (`hour`, `kind`, `runner`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
