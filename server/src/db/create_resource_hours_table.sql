USE `AnsibleForms`;
CREATE TABLE `resource_hours` (
  -- one row per node and hour (its start, UTC) : what the processor and the memory were, minute by minute
  `hour` datetime NOT NULL,
  `node` varchar(250) NOT NULL,
  -- how many minutes were measured in it, and their averages added up (percentages)
  `minutes` int(11) NOT NULL,
  `cpu_sum` double NOT NULL,
  `memory_sum` double NOT NULL,
  `app_memory_sum` double NOT NULL,
  -- its highest minute, and when
  `cpu_highest` double NOT NULL,
  `cpu_highest_at` datetime NOT NULL,
  `memory_highest` double NOT NULL,
  `memory_highest_at` datetime NOT NULL,
  -- the minutes the processor was over 90 %
  `busy_minutes` int(11) NOT NULL,
  -- its last minute, and when
  `cpu_last` double NOT NULL,
  `memory_last` double NOT NULL,
  `last_at` datetime NOT NULL,
  PRIMARY KEY (`hour`, `node`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;
