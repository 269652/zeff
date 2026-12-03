-- A mail's whole text, where its source reads it and the preview (its first 1000 characters) cuts it: an answer's deadline
-- often stands further down. The preview stays as it was (a mail's key may be made of it).
ALTER TABLE `emails` ADD `body` text;
