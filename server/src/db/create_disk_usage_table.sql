USE `AnsibleForms`;
CREATE TABLE `disk_usage` (
  -- one row a day : how full the disk was when last measured in it, at the database's calendar
  `day` date NOT NULL,
  `total_bytes` bigint(20) NOT NULL,
  `used_bytes` bigint(20) NOT NULL,
  PRIMARY KEY (`day`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;
