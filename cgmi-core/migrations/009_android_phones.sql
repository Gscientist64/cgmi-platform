-- Phones with the Android app, next to browsers. Existing entries are browsers and stay as they are.
ALTER TABLE push_devices ADD COLUMN kind text NOT NULL DEFAULT 'WEB' CHECK (kind IN ('WEB','ANDROID'));
-- An Android phone has only an address (its Firebase token). A browser also has the two keys its messages are locked with.
ALTER TABLE push_devices DROP CONSTRAINT push_devices_check;
ALTER TABLE push_devices ADD CONSTRAINT push_devices_check CHECK (
  (endpoint IS NULL) = (removed_at IS NOT NULL)
  AND (p256dh IS NULL) = (endpoint IS NULL OR kind = 'ANDROID')
  AND (auth IS NULL) = (p256dh IS NULL)
);
