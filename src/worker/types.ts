export type User = {
  id: string;
  email: string;
  username: string;
  display_name: string;
  avatar_image_id: string | null;
};

export type AppEnv = {
  Bindings: Env;
  Variables: { user: User | null };
};
