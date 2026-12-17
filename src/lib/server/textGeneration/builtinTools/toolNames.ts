/**
 * Names of builtin tools that other modules refer to in text the model reads (a stored-file note names
 * the tools that open the file). Kept apart from the tools so naming one does not load them all.
 */
export const DOC_READ_TOOL_NAME = "doc_read";
export const LOOK_DOC_TOOL_NAME = "look_doc";
export const ADD_KNOWLEDGE_FILE_TOOL_NAME = "add_knowledge_file";
/** The retired `browse` tool (ADR 0144): never offered, but its name stays reserved, so a stored conversation's old calls are still known. */
export const BROWSE_TOOL_NAME = "browse";
