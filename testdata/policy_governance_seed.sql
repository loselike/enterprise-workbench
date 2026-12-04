-- Keep the B department synthetic performance dashboard populated in the demo.
UPDATE pilot_directory_person
SET business_permissions = ARRAY['performanceDetail']
WHERE code = 'E003';
