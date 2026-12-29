USE `AnsibleForms`;
CREATE TABLE `folder_usage` (
  -- one row a day : the persistent folders as last measured in it, at the database's calendar
  `day` date NOT NULL,
  -- what lib/storage.js measured, as JSON : [{ name, path, bytes, files, changedAt, ... }]
  `folders` mediumtext CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  PRIMARY KEY (`day`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
