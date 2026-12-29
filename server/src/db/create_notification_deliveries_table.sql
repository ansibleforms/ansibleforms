USE `AnsibleForms`;
CREATE TABLE `notification_deliveries` (
  `id` bigint(20) NOT NULL AUTO_INCREMENT,
  -- when it was sent, or given up, at the database's clock
  `created_at` datetime NOT NULL DEFAULT current_timestamp(),
  -- the channel by its name (Connections > Notifications), as it was named then ; NULL without one
  `channel` varchar(250) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  -- mail, slack, teams, telegram or webhook ; NULL for a channel not found
  `type` varchar(20) DEFAULT NULL,
  -- what it said : status, approval, or the job's event (launch, relaunch, delete ...)
  `event` varchar(50) DEFAULT NULL,
  -- the job it is about, and its form : no foreign key, so it outlives the job's cleanup
  `job_id` int(11) DEFAULT NULL,
  `form` varchar(250) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  -- a mail's addresses ; never the message itself
  `recipients` varchar(1000) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  -- sent, failed or skipped (its channel turned off, no active mail channel)
  `outcome` varchar(10) NOT NULL,
  -- why it was not sent
  `error` varchar(1000) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_notification_deliveries_created` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
