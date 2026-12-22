// A stand-in for Ori's server that uses the Keychain itself. Only
// keychain.test.sh builds it; it is in no release.
//
//   keychain-probe create <keychain file> <account> <value>
//   keychain-probe read   <keychain file> <account>
//
// It names the keychain file in every call and never lets macOS show a
// dialog: a read that would ask is refused instead.
#include <Security/Security.h>
#include <stdio.h>
#include <string.h>

#ifndef BUILD
#define BUILD "?"
#endif
#define SERVICE "ori-keychain-check"

static int done(OSStatus status) {
    fprintf(stderr, "build %s: status %d\n", BUILD, (int)status);
    return status == errSecSuccess ? 0 : 1;
}

int main(int argc, char **argv) {
    if (argc < 4) return 2;
    const char *account = argv[3];
    SecKeychainRef keychain = NULL;
    OSStatus status = SecKeychainSetUserInteractionAllowed(false);
    if (status == errSecSuccess) status = SecKeychainOpen(argv[2], &keychain);
    if (status != errSecSuccess) return done(status);

    if (strcmp(argv[1], "create") == 0 && argc == 5) {
        // With no access list given, macOS trusts the program that asks.
        return done(SecKeychainAddGenericPassword(keychain, (UInt32)strlen(SERVICE), SERVICE, (UInt32)strlen(account), account,
                                                  (UInt32)strlen(argv[4]), argv[4], NULL));
    }
    if (strcmp(argv[1], "read") == 0) {
        UInt32 length = 0;
        void *data = NULL;
        status = SecKeychainFindGenericPassword(keychain, (UInt32)strlen(SERVICE), SERVICE, (UInt32)strlen(account), account,
                                                &length, &data, NULL);
        if (status == errSecSuccess) {
            printf("%.*s\n", (int)length, (char *)data);
            SecKeychainItemFreeContent(NULL, data);
        }
        return done(status);
    }
    return 2;
}
