// The application supplies its native query and an explicit public projection.
export function firestoreAdapter({ query, mapDocument }) {
  if (typeof query !== 'function' || typeof mapDocument !== 'function')
    throw new TypeError(
      'Provide a Firestore query builder and a document mapper'
    );
  const documents = (snapshot) => snapshot.docs.map(mapDocument);
  return {
    async read(selector, options) {
      return documents(await query(selector, options).get());
    },
    observe(selector, options, { next, error }) {
      return query(selector, options).onSnapshot((snapshot) => {
        try {
          next(documents(snapshot));
        } catch (failure) {
          error(failure);
        }
      }, error);
    },
  };
}
