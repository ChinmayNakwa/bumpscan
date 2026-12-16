// Placeholder for an optional native fast path (not wired up yet).
#include <cstdint>

extern "C" uint32_t fasthash_fnv1a(const unsigned char* data, unsigned long len) {
  uint32_t h = 0x811c9dc5u;
  for (unsigned long i = 0; i < len; i++) {
    h ^= data[i];
    h *= 0x01000193u;
  }
  return h;
}
