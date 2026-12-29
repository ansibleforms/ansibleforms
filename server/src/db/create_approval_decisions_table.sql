USE `AnsibleForms`;
CREATE TABLE `approval_decisions` (
  `id` bigint(20) NOT NULL AUTO_INCREMENT,
  -- when it was decided, at the server's clock
  `decided_at` datetime NOT NULL,
  -- the job, its form and the approval's title : no foreign key, so it outlives the job's cleanup
  `job_id` int(11) NOT NULL,
  `form` varchar(250) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `title` varchar(512) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  -- approve or reject, and whether nobody did : its timeout ran out
  `result` varchar(7) NOT NULL,
  `timed_out` tinyint(4) NOT NULL DEFAULT 0,
  -- who decided it, and the users they stood in for (type/username) ; several when it needed several
  `user` varchar(1000) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `on_behalf_of` varchar(1000) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  -- what the last of them said with it
  `comment` varchar(1000) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  -- how long the job waited for it ; NULL for one decided before this was kept
  `waited_seconds` int(11) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_approval_decisions_decided` (`decided_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
