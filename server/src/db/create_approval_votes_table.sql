USE `AnsibleForms`;
CREATE TABLE `approval_votes` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  -- the job voted on : no foreign key, so the vote outlives the job's cleanup (an audit trail)
  `job_id` int(11) NOT NULL,
  -- the approval point voted on : the round stamped when the job began to wait (models/approvalVote.model.js),
  -- '' for a job that was waiting before votes were kept
  `round` varchar(36) NOT NULL DEFAULT '',
  -- what the votes are kept by once the job is gone : its form, and the approval's title (a workflow's node name)
  `form` varchar(250) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `title` varchar(512) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  -- who voted : its username and type (local, ldap, azuread, oidc), as signed in
  `user` varchar(250) NOT NULL,
  `user_type` varchar(20) NOT NULL,
  -- approve or reject
  `vote` varchar(7) NOT NULL,
  -- what the voter said with it, optional
  `comment` mediumtext CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  -- one vote per user and approval point
  UNIQUE KEY `uk_approval_votes_round_user` (`job_id`, `round`, `user`, `user_type`),
  KEY `idx_approval_votes_created` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
