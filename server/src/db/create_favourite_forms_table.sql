USE `AnsibleForms`;
CREATE TABLE `favourite_forms` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  -- the user who starred it : its username and type (local, ldap, azuread, oidc), as signed in
  `user` varchar(250) NOT NULL,
  `user_type` varchar(20) NOT NULL,
  -- the form's name : a renamed or deleted form is no longer listed (models/favouriteForm.model.js)
  `form` varchar(250) NOT NULL,
  `created_at` datetime NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_favourite_forms_user_form` (`user`, `user_type`, `form`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
