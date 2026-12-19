USE `AnsibleForms`;
-- the messages that asked for an approval, one per channel and stage (models/approvalMessage.model.js) :
-- what a vote or the end of the stage edits (Telegram) or follows up (Teams, a Slack webhook).
-- Removed with their job
CREATE TABLE `approval_messages` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `job_id` int(11) NOT NULL,
  -- the stage's round (lib/approvalStages.js) the message asked for
  `round` varchar(36) NOT NULL,
  -- the channel (Connections > Notifications) and its type when it was sent
  `channel` varchar(250) NOT NULL,
  `channel_type` varchar(20) NOT NULL,
  -- where the message is, for an edit : Telegram's chat and message id ; NULL for a webhook's
  `chat_id` varchar(250) DEFAULT NULL,
  `message_id` varchar(250) DEFAULT NULL,
  -- what it said (its title and text), so an edit says it again with the votes under it
  `title` varchar(500) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `text` text CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  -- the stage's end was said (an edit or a follow-up) : nothing more is sent for it
  `ended` tinyint(4) NOT NULL DEFAULT 0,
  `posted_at` datetime NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_approval_messages_job` (`job_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
