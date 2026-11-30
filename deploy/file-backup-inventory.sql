SELECT object_key, object_size FROM (
    SELECT object_key, object_size FROM pilot_file
    UNION ALL
    SELECT object_key, object_size FROM pilot_file_version
    UNION ALL
    SELECT object_key, object_size FROM pilot_chat_attachment
) AS stored
WHERE object_key IS NOT NULL
ORDER BY object_key, object_size;
