-- name: SearchHistory :many
SELECT m.id, m.sender, m.created_at,
       CASE WHEN char_length(m.body) <= 180 THEN m.body
            ELSE substring(m.body FROM greatest(1, strpos(lower(m.body), lower(sqlc.arg(keyword)::text)) - 10) FOR 180)
       END::text AS snippet,
       coalesce(a.name, '')::text AS file_name,
       coalesce(a.object_size, octet_length(a.contents), 0)::integer AS file_size,
       coalesce(category.kind, '')::text AS file_kind
FROM pilot_message m
LEFT JOIN pilot_chat_attachment a ON a.message_id = m.id
LEFT JOIN LATERAL (
    SELECT CASE
        WHEN a.media_type = 'application/pdf' OR suffix.ext = 'pdf' THEN 'pdf'
        WHEN a.media_type LIKE 'image/%' OR suffix.ext IN ('jpg','jpeg','png','gif','webp','bmp','tif','tiff','svg','heic') THEN 'image'
        WHEN a.media_type LIKE 'audio/%' OR a.media_type LIKE 'video/%'
            OR suffix.ext IN ('mp3','m4a','wav','flac','ogg','mp4','mov','avi','mkv','webm') THEN 'media'
        WHEN suffix.ext IN ('xls','xlsx','xlsm','csv','tsv','ods') THEN 'sheet'
        WHEN suffix.ext IN ('ppt','pptx','pptm','odp','key') THEN 'presentation'
        WHEN suffix.ext IN ('doc','docx','docm','odt','rtf','txt','md','pages') THEN 'document'
        WHEN suffix.ext IN ('zip','rar','7z','tar','gz','bz2','xz') OR a.media_type = 'application/zip' THEN 'archive'
        ELSE 'other'
    END AS kind
    FROM (SELECT substring(lower(a.name) FROM '[.]([^.]+)$') AS ext) suffix
    WHERE a.message_id IS NOT NULL
) category ON true
WHERE m.department = sqlc.arg(scope)::text
  AND m.thread_key = sqlc.arg(thread)::text
  AND m.id > sqlc.arg(visible_after)::bigint
  AND (NOT sqlc.arg(only_system)::boolean OR m.sender = '工作台')
  AND (sqlc.arg(before_id)::bigint = 0 OR m.id < sqlc.arg(before_id)::bigint)
  AND (NOT sqlc.arg(files_only)::boolean OR a.message_id IS NOT NULL)
  AND (sqlc.arg(file_kind)::text = '' OR category.kind = sqlc.arg(file_kind)::text)
  AND (sqlc.arg(sender_filter)::text = '' OR strpos(lower(m.sender), lower(sqlc.arg(sender_filter)::text)) > 0)
  AND (sqlc.narg(sent_from)::timestamptz IS NULL OR m.created_at >= sqlc.narg(sent_from))
  AND (sqlc.narg(sent_until)::timestamptz IS NULL OR m.created_at < sqlc.narg(sent_until))
  AND (sqlc.arg(keyword)::text = ''
       OR strpos(lower(m.sender), lower(sqlc.arg(keyword)::text)) > 0
       OR strpos(lower(coalesce(a.name, '')), lower(sqlc.arg(keyword)::text)) > 0
       OR (NOT sqlc.arg(files_only)::boolean
           AND (strpos(lower(m.body), lower(sqlc.arg(keyword)::text)) > 0
                OR strpos(lower(array_to_string(m.mentions, ' ')), lower(sqlc.arg(keyword)::text)) > 0)))
ORDER BY m.id DESC
LIMIT 21;

-- name: MessageContext :many
WITH neighbors AS (
    (SELECT id FROM pilot_message
     WHERE department = sqlc.arg(scope)::text AND thread_key = sqlc.arg(thread)::text
       AND id > sqlc.arg(visible_after)::bigint
       AND (NOT sqlc.arg(only_system)::boolean OR sender = '工作台') AND id <= sqlc.arg(anchor_id)::bigint
     ORDER BY id DESC LIMIT 26)
    UNION ALL
    (SELECT id FROM pilot_message
     WHERE department = sqlc.arg(scope)::text AND thread_key = sqlc.arg(thread)::text
       AND id > sqlc.arg(visible_after)::bigint
       AND (NOT sqlc.arg(only_system)::boolean OR sender = '工作台') AND id > sqlc.arg(anchor_id)::bigint
     ORDER BY id ASC LIMIT 24)
)
SELECT m.id, m.sender, m.body, m.created_at, m.mentions,
       (SELECT count(*) FROM pilot_chat_read r
        WHERE r.department = m.department AND r.thread_key = sqlc.arg(read_key)::text
          AND r.member <> m.sender AND r.through_id >= m.id) AS read_by,
       coalesce(a.name, '')::text AS file_name,
       coalesce(a.media_type, '')::text AS media_type,
       coalesce(a.object_size, octet_length(a.contents), 0)::integer AS file_size,
       previous.id AS reply_to, coalesce(CASE WHEN previous.body = '' THEN '[附件]' ELSE left(previous.body, 120) END, '')::text AS reply_text
FROM neighbors n
JOIN pilot_message m ON m.id = n.id
LEFT JOIN pilot_chat_attachment a ON a.message_id = m.id
LEFT JOIN pilot_message previous ON previous.id = m.reply_to AND previous.id > sqlc.arg(visible_after)::bigint
ORDER BY m.id;
