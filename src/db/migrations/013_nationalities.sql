-- W2.D cutover: the single citizenship country becomes a list of nationalities (more than one allowed).
-- A student can hold several passports, and fee status depends on all of them. Existing rows move their
-- one value into the list so nothing is lost; the old column then goes away.
UPDATE profile
   SET nationalities_json = json_array(trim(citizenship_country))
 WHERE citizenship_country IS NOT NULL
   AND trim(citizenship_country) <> ''
   AND nationalities_json IS NULL;

ALTER TABLE profile DROP COLUMN citizenship_country;
