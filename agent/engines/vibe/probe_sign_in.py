# Says whether the system keyring holds a Mistral sign-in for Vibe, in one word, without
# reading or unlocking anything: the Secret Service is searched by attribute only.
#   yes | no | locked-item (there, but locked) | locked | absent (no keyring) | unknown
import sys


def look():
    import keyring
    from keyring.backends import SecretService, chainer, fail, null

    b = keyring.get_keyring()
    backends = list(b.backends) if isinstance(b, chainer.ChainerBackend) else [b]
    backends = [x for x in backends if not isinstance(x, (fail.Keyring, null.Keyring))]
    if not backends:
        return "absent"
    secret = next((x for x in backends if isinstance(x, SecretService.Keyring)), None)
    if secret is None:
        return "unknown"
    import secretstorage

    names = secret.schemes[secret.scheme]
    bus = secretstorage.dbus_init()
    locked = False
    for arg in sys.argv[1:]:
        service, user = arg.split("=", 1)
        for item in secretstorage.search_items(bus, {names["service"]: service, names["username"]: user}):
            if not item.is_locked():
                return "yes"
            locked = True
    if locked:
        return "locked-item"
    try:
        return "locked" if secretstorage.get_collection_by_alias(bus, "default").is_locked() else "no"
    except secretstorage.ItemNotFoundException:
        # a service nobody has made a keyring in: saving there would prompt
        return "locked"


print(look())
