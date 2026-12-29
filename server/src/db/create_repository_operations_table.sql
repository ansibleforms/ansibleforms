USE `AnsibleForms`;
CREATE TABLE `repository_operations` (
  `id` bigint(20) NOT NULL AUTO_INCREMENT,
  -- when it started, at the server's clock
  `started_at` datetime NOT NULL,
  -- the repository by its name, as it was named then : no foreign key, so it outlives it
  `repository` varchar(250) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  -- pull, clone (its first pull), reset (cloned again) or push
  `action` varchar(10) NOT NULL,
  -- what started it : user, schedule, start (the server's), workflow, settings (a change saved) or unknown
  `source` varchar(10) NOT NULL,
  -- the user, for one started by a user
  `user` varchar(250) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  -- NULL for one interrupted, its node gone
  `duration_ms` int(11) DEFAULT NULL,
  -- success or failed
  `status` varchar(10) NOT NULL,
  -- why it failed, without passwords nor tokens
  `error` varchar(1000) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_repository_operations_started` (`started_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
