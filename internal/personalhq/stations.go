package personalhq

// BuiltStationsKey records optional buildings in build order. An empty list is
// a new HQ with only Notes; an absent record preserves the legacy full grounds.
// Station membership is independent of layout, account grants and setup state.
const BuiltStationsKey = "hq_built_stations"
