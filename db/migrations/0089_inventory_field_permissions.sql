-- Preserve the field access of existing inventory readers. New custom roles opt in.
UPDATE access_roles AS role
SET permissions = role.permissions || ARRAY(
  SELECT field_permission
  FROM unnest(ARRAY['inventory.price.read', 'inventory.location.read']) AS field_permission
  WHERE NOT (field_permission = ANY(role.permissions))
), updated_at = now()
WHERE (role.key = 'admin' OR 'inventory.read' = ANY(role.permissions))
  AND NOT (role.permissions @> ARRAY['inventory.price.read', 'inventory.location.read']::text[]);
