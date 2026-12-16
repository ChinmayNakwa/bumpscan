{
  "targets": [
    {
      "target_name": "fasthash_native",
      "sources": ["native/addon.cc"],
      "actions": [
        {
          "action_name": "prebuild",
          "inputs": ["scripts/prebuild.js"],
          "outputs": ["build/.prebuild-stamp"],
          "action": ["node", "scripts/prebuild.js"]
        }
      ]
    }
  ]
}
