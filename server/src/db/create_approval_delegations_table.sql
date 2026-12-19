USE `AnsibleForms`;
-- a user away hands their approvals to another for a while (models/approvalDelegation.model.js) :
-- the delegate approves or rejects for them, from the first day to the last, both included, in
-- the app's time zone. Users written type/username (ldap/maria, local/bob)
CREATE TABLE `approval_delegations` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  -- whose approvals are delegated, and who approves for them
  `user` varchar(271) NOT NULL,
  -- who approves for them : a user (type/username), a group (type/group) or a role (its name)
  `delegate_type` varchar(10) NOT NULL DEFAULT 'user',
  `delegate_to` varchar(271) NOT NULL,
  `start` date NOT NULL,
  `end` date NOT NULL,
  `comment` varchar(500) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  -- the repository and the file it comes from ; NULL for one kept in the app only
  -- (lib/repoObjects)
  `repository` varchar(250) DEFAULT NULL,
  `repo_file` varchar(500) DEFAULT NULL,
  -- who made it in the app (type/username)
  `created_by` varchar(271) DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  -- a user's delegations never meet : one per first day at least
  UNIQUE KEY `uk_approval_delegations_user_start` (`user`, `start`),
  KEY `idx_approval_delegations_delegate` (`delegate_to`, `start`, `end`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
