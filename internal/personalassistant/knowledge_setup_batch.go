package personalassistant

// Historical source IDs are only used to recognize old records, never to
// create, approve or resume suggestions. Confirmed Memory stays in place.
const SetupBatchSourceKind = "setup_batch"

func retiredKnowledgeSource(kind string) bool {
	return kind == "file_janitor" || kind == SetupBatchSourceKind
}
